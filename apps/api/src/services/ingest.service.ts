// Concept: one transaction per batch. History, current state and the outgoing event commit together.
// A crash at any point leaves either all of them or none.
import { randomUUID } from 'node:crypto';
import { EVENT_SCHEMA_VERSION, type IngestResult, type PulseEvent, type TelemetrySample } from '@pulse/contracts';
import type { Database } from '@pulse/database';
import { currentTraceparent, withSpan, type MetricsRegistry } from '@pulse/platform';
import { AppError } from '../errors.ts';
import type { AgentIdentity } from '../repositories/agent.repo.ts';
import { countOwnedMachines, updateLatestIfNewer } from '../repositories/machine.repo.ts';
import { insertOutboxEvents } from '../repositories/outbox.repo.ts';
import { insertNewSamples, sampleKey } from '../repositories/telemetry.repo.ts';

export function createIngestService(db: Database, metrics: MetricsRegistry) {
  return {
    ingest: (agent: AgentIdentity, batch: TelemetrySample[]): Promise<IngestResult> =>
      withSpan('ingest batch', { attributes: { 'pulse.samples': batch.length } }, () => ingestBatch(agent, batch)),
  };

  async function ingestBatch(agent: AgentIdentity, batch: TelemetrySample[]): Promise<IngestResult> {
    const { organisationId } = agent;
    // One order for every batch. Two overlapping batches then lock machines in the same order and cannot deadlock.
    const samples = [...new Map(batch.map((sample) => [sampleKey(sample), sample])).values()].sort(
      (a, b) => (a.machineId < b.machineId ? -1 : a.machineId > b.machineId ? 1 : a.sequence - b.sequence),
    );
    const machineIds = [...new Set(samples.map((sample) => sample.machineId))];

    const refused = new AppError('forbidden', 'The batch names a machine this agent may not report for');
    if (agent.kind === 'enrolment') throw refused;
    if (agent.kind === 'machine' && machineIds.some((id) => id !== agent.machineId)) throw refused;

    const traceparent = currentTraceparent();
    const result = await db.transaction(async (tx) => {
      if ((await countOwnedMachines(tx, organisationId, machineIds)) !== machineIds.length) throw refused;
      const newKeys = await insertNewSamples(tx, organisationId, samples);
      const fresh = samples.filter((sample) => newKeys.has(sampleKey(sample)));
      if (fresh.length === 0) return { accepted: 0, duplicates: batch.length, stale: 0 };

      // Samples are sorted, so the last one per machine is the newest.
      const newest = [...new Map(fresh.map((sample) => [sample.machineId, sample])).values()];
      const updated = await updateLatestIfNewer(tx, organisationId, newest);
      await insertOutboxEvents(tx, fresh.map((sample) => toEvent(organisationId, sample, traceparent)));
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
  }
}
export type IngestService = ReturnType<typeof createIngestService>;

function toEvent(organisationId: string, sample: TelemetrySample, traceparent: string | undefined): PulseEvent {
  return {
    eventId: randomUUID(),
    schemaVersion: EVENT_SCHEMA_VERSION,
    type: 'telemetry.received',
    organisationId,
    machineId: sample.machineId,
    sequence: sample.sequence,
    occurredAt: sample.measuredAt,
    payload: sample,
    ...(traceparent ? { traceparent } : {}),
  };
}
