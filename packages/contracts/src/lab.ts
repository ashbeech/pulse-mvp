// Concept: a closed command set. The Lab accepts only these scenarios, services and actions.
// Anything else fails validation before it gets near the Docker socket.
import { z } from 'zod';

export const LabScenarioSchema = z.enum([
  'stop_api_replica', 'stop_redis', 'stop_worker', 'ingest_flood', 'dashboard_stampede', 'overload', 'cpu_spike',
  'disconnect_machines', 'duplicates_out_of_order', 'cross_tenant_attempt',
]);
export type LabScenario = z.infer<typeof LabScenarioSchema>;

export const ControllableServiceSchema = z.enum(['api', 'redis', 'worker']);
export type ControllableService = z.infer<typeof ControllableServiceSchema>;

/** Switched per replica through `/internal/flags` for baseline versus optimised runs. */
export const FeatureFlagsSchema = z.strictObject({ cache: z.boolean(), coalescing: z.boolean(), admission: z.boolean() });
export type FeatureFlags = z.infer<typeof FeatureFlagsSchema>;

export const StartScenarioSchema = z.strictObject({
  scenario: LabScenarioSchema,
  /** Used by the stampede only. Off turns the cache, coalescing and admission control off for the run. */
  protection: z.boolean().default(true),
});
export type StartScenario = z.input<typeof StartScenarioSchema>;

/** What a load run measured, from the client side except for the query count. */
export const LoadResultSchema = z.strictObject({
  protection: z.boolean(),
  connections: z.int(),
  seconds: z.number(),
  requests: z.int(),
  requestsPerSecond: z.number(),
  p50: z.number().nullable(),
  p95: z.number().nullable(),
  p99: z.number().nullable(),
  succeeded: z.int(),
  refused: z.int(),
  failed: z.int(),
  /** History queries that reached Postgres. Background ingest is not counted. */
  historyQueries: z.int(),
  /** Snapshot requests sent at the same time, to show that essential reads keep working. */
  essential: z.strictObject({ succeeded: z.int(), failed: z.int(), p95: z.number().nullable() }).nullable(),
});
export type LoadResult = z.infer<typeof LoadResultSchema>;

export const LabRunSchema = z.strictObject({
  id: z.int(),
  scenario: LabScenarioSchema,
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  status: z.enum(['running', 'done', 'failed']),
  summary: z.string(),
  machineId: z.uuid().nullable(),
  load: LoadResultSchema.nullable(),
});
export type LabRun = z.infer<typeof LabRunSchema>;

const perReplica = z.record(z.string(), z.number());
/** One second of measurements. Null means it could not be measured, which is different from zero. */
export const LabPointSchema = z.strictObject({
  at: z.number(),
  readsPerSecond: z.number(),
  ingestPerSecond: z.number(),
  p50: z.number().nullable(),
  p95: z.number().nullable(),
  p99: z.number().nullable(),
  queriesPerSecond: z.number(),
  cacheHitPercent: z.number().nullable(),
  eventLoopLagMs: perReplica,
  connections: perReplica,
  outboxDepth: z.number().nullable(),
  outboxOldestMs: z.number().nullable(),
  alertsLag: z.number().nullable(),
  fanoutLag: z.number().nullable(),
  refusedIngestPerSecond: z.number(),
  refusedReadsPerSecond: z.number(),
  duplicatesPerSecond: z.number(),
  stalePerSecond: z.number(),
});
export type LabPoint = z.infer<typeof LabPointSchema>;

export const LabContainerSchema = z.strictObject({ name: z.string(), service: z.string(), running: z.boolean() });
export type LabContainer = z.infer<typeof LabContainerSchema>;

export const LabStateSchema = z.strictObject({
  containers: z.array(LabContainerSchema),
  runs: z.array(LabRunSchema),
  /** When the Lab will restart whatever it stopped, unless someone does it first. */
  restoreAt: z.number().nullable(),
  points: z.array(LabPointSchema),
});
export type LabState = z.infer<typeof LabStateSchema>;
