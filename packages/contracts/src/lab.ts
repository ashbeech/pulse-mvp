// Concept: a closed command set. The Lab accepts only these scenarios, services and actions.
// Anything else fails validation before it gets near the Docker socket.
import { z } from 'zod';

export const LabScenarioSchema = z.enum([
  'stop_api_replica',
  'stop_redis',
  'stop_worker',
  'ingest_flood',
  'dashboard_stampede',
  'overload',
  'cpu_spike',
  'disconnect_machines',
  'duplicates_out_of_order',
  'cross_tenant_attempt',
]);
export type LabScenario = z.infer<typeof LabScenarioSchema>;

export const ControllableServiceSchema = z.enum(['api', 'redis', 'worker']);
export type ControllableService = z.infer<typeof ControllableServiceSchema>;

export const ServiceActionSchema = z.strictObject({
  service: ControllableServiceSchema,
  action: z.enum(['stop', 'start', 'restart']),
});
export type ServiceAction = z.infer<typeof ServiceActionSchema>;

/** Switched per replica through `/internal/flags` for baseline versus optimised runs. */
export const FeatureFlagsSchema = z.strictObject({
  cache: z.boolean(),
  coalescing: z.boolean(),
  admission: z.boolean(),
});
export type FeatureFlags = z.infer<typeof FeatureFlagsSchema>;
