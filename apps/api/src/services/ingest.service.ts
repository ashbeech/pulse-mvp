// Concept: one transaction per batch. History, current state and the outgoing event commit together.
// A crash at any point leaves either all of them or none.
import { randomUUID } from 'node:crypto';
import { EVENT_SCHEMA_VERSION, type IngestResult, type PulseEvent, type TelemetrySample } from '@pulse/contracts';
import type { Database } from '@pulse/database';
import type { MetricsRegistry } from '@pulse/platform';
import { AppError } from '../errors.ts';
import { countOwnedMachines, updateLatestIfNewer } from '../repositories/machine.repo.ts';
import { insertOutboxEvents } from '../repositories/outbox.repo.ts';
import { insertNewSamples, sampleKey } from '../repositories/telemetry.repo.ts';

export function createIngestService(db: Database, metrics: MetricsRegistry) {
  return {
    async ingest(organisationId: string, batch: TelemetrySample[]): Promise<IngestResult> {
      // One order for every batch. Two overlapping batches then lock machines in the same order and cannot deadlock.
      const samples = [...new Map(batch.map((sample) => [sampleKey(sample), sample])).values()].sort(
        (a, b) => (a.machineId < b.machineId ? -1 : a.machineId > b.machineId ? 1 : a.sequence - b.sequence),
      );
      const machineIds = [...new Set(samples.map((sample) => sample.machineId))];

      const result = await db.transaction(async (tx) => {
        if ((await countOwnedMachines(tx, organisationId, machineIds)) !== machineIds.length) {
          throw new AppError('forbidden', 'The batch names a machine this agent may not report for');
        }
        const newKeys = await insertNewSamples(tx, organisationId, samples);
        const fresh = samples.filter((sample) => newKeys.has(sampleKey(sample)));
        if (fresh.length === 0) return { accepted: 0, duplicates: batch.length, stale: 0 };

        // Samples are sorted, so the last one per machine is the newest.
        const newest = [...new Map(fresh.map((sample) => [sample.machineId, sample])).values()];
        const updated = await updateLatestIfNewer(tx, organisationId, newest);
        await insertOutboxEvents(tx, fresh.map((sample) => toEvent(organisationId, sample)));
        return {
          accepted: fresh.length,
          duplicates: batch.length - fresh.length,
          stale: fresh.filter((sample) => !updated.has(sample.machineId)).length,
        };
      });

      metrics.increment('ingest.accepted', result.accepted);
      metrics.increment('ingest.duplicates', result.duplicates);
      metrics.increment('ingest.stale', result.stale);
      return result;
    },
  };
}
export type IngestService = ReturnType<typeof createIngestService>;

function toEvent(organisationId: string, sample: TelemetrySample): PulseEvent {
  return {
    eventId: randomUUID(),
    schemaVersion: EVENT_SCHEMA_VERSION,
    type: 'telemetry.received',
    organisationId,
    machineId: sample.machineId,
    sequence: sample.sequence,
    occurredAt: sample.measuredAt,
    payload: sample,
  };
}
