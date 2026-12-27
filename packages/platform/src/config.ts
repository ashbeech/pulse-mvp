// Concept: fail fast on bad configuration. Each service validates its environment once, at startup.
// Operating limits live here so there is one place to read or change them.
import { z } from 'zod';

export const TUNING = {
  telemetry: { intervalMs: 3_000 },
  alerts: {
    sustainMs: 15_000,
    cpu: { openAbove: 90, closeBelow: 80 },
    memory: { openAbove: 92, closeBelow: 85 },
  },
  offline: { afterMs: 15_000, sweepEveryMs: 5_000 },
  retention: { rawMs: 2 * 60 * 60 * 1_000, rollupMs: 25 * 60 * 60 * 1_000, sweepEveryMs: 60_000 },
  partitions: { minutes: 15, aheadMs: 2 * 60 * 60 * 1_000 },
  /** Recent minutes are calculated again each time, so readings up to three minutes late are still counted. */
  rollup: { everyMs: 20_000, recalculateMinutes: 3 },
  outbox: { batchSize: 500, idleMs: 100 },
  streams: {
    /** About ten minutes of normal load. Redis may trim entries that a stopped worker has not read yet. */
    eventsMaxLength: 200_000,
    /** How long a disconnected browser can still catch up by replay. */
    replayWindowMs: 5 * 60 * 1_000,
    readCount: 500,
    blockMs: 2_000,
    maxAttempts: 5,
    claimIdleMs: 60_000,
  },
  live: {
    flushMs: 250,
    heartbeatMs: 15_000,
    /** A browser this far behind is disconnected and told to fetch a fresh snapshot. */
    maxBufferedBytes: 1_000_000,
  },
  /** Per API replica. Three replicas see about 111 samples per second each in normal running. */
  ingest: { samplesPerSecond: 400, burstSeconds: 2 },
  admission: { lagWindowMs: 500, maxLagMs: 100, maxQueriesWaiting: 8 },
  /** Connections per replica for history queries, kept apart from the ones that ingest and the snapshot use. */
  reporting: { poolSize: 2 },
  simulator: { maxRetryDelayMs: 5_000 },
} as const;

export const DatabaseEnvSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
});

export const RedisEnvSchema = z.object({ REDIS_URL: z.url({ protocol: /^rediss?$/ }) });

export const SessionEnvSchema = z.object({
  SESSION_SECRET: z.string().min(32),
  /** Off for local HTTP. Safari ignores Secure cookies on http://localhost. */
  COOKIE_SECURE: z.stringbool().default(false),
});

export const InternalEnvSchema = z.object({
  INTERNAL_TOKEN: z.string().min(16),
  INTERNAL_PORT: z.coerce.number().int().min(1).max(65_535).default(9_000),
});

export const SeedEnvSchema = z.object({
  DEMO_PASSWORD: z.string().min(8),
  ACME_AGENT_TOKEN: z.string().min(24),
  GLOBEX_AGENT_TOKEN: z.string().min(24),
  ACME_ENROLMENT_TOKEN: z.string().min(24),
});

/** Names every bad variable but never prints a value, because some of them are secrets. */
export function loadConfig<T extends z.ZodType>(schema: T, env: NodeJS.ProcessEnv = process.env): z.output<T> {
  const result = schema.safeParse(env);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => `${issue.path.join('.')} (${issue.code})`);
  throw new Error(`Invalid configuration: ${problems.join(', ')}`);
}
