// Concept: runtime validation at a trust boundary.
// One Zod schema defines a valid reading, and the TypeScript type is inferred from it.
import { z } from 'zod';

export const MAX_BATCH_SIZE = 500;

const percent = z.number().min(0).max(100);

export const TelemetrySampleSchema = z.strictObject({
  machineId: z.uuid(),
  /** Increases with every sample from one machine. Starts at the clock time in ms, so restarts never go backwards. */
  sequence: z.int().nonnegative(),
  measuredAt: z.iso.datetime(),
  cpuPercent: percent,
  memoryPercent: percent,
  diskPercent: percent,
  networkLatencyMs: z.number().nonnegative().max(60_000),
  packetLossPercent: percent,
  uptimeSeconds: z.int().nonnegative().max(2_147_483_647),
});
export type TelemetrySample = z.infer<typeof TelemetrySampleSchema>;

export const IngestBatchSchema = z.strictObject({
  samples: z.array(TelemetrySampleSchema).min(1).max(MAX_BATCH_SIZE),
});
export type IngestBatch = z.infer<typeof IngestBatchSchema>;

export const IngestResultSchema = z.strictObject({
  /** Rows stored for the first time. */
  accepted: z.int().nonnegative(),
  /** Samples already stored, dropped by the unique constraint. */
  duplicates: z.int().nonnegative(),
  /** New samples that were older than the machine's current state. Kept in history only. */
  stale: z.int().nonnegative(),
});
export type IngestResult = z.infer<typeof IngestResultSchema>;
