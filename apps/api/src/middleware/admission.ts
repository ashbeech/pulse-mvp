// Concept: refuse work early to protect work already accepted. Ingest has a fixed budget per replica and answers 429.
// Under pressure, non-essential reads answer 503 so the snapshot and the live stream keep working.
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { FeatureFlags } from '@pulse/contracts';
import { TUNING, type MetricsRegistry } from '@pulse/platform';
import { AppError } from '../errors.ts';

/** Refills at a steady rate up to a limit, so short bursts pass and sustained floods do not. */
export class TokenBucket {
  readonly #perSecond: number;
  readonly #capacity: number;
  #tokens: number;
  #updatedAt: number;

  constructor(perSecond: number, capacity: number, now = Date.now()) {
    this.#perSecond = perSecond;
    this.#capacity = capacity;
    this.#tokens = capacity;
    this.#updatedAt = now;
  }

  /** Returns 0 when admitted, or the number of milliseconds until enough tokens will be available. */
  take(amount: number, now = Date.now()): number {
    this.#tokens = Math.min(this.#capacity, this.#tokens + ((now - this.#updatedAt) / 1_000) * this.#perSecond);
    this.#updatedAt = now;
    if (this.#tokens >= amount) {
      this.#tokens -= amount;
      return 0;
    }
    return Math.ceil(((Math.min(amount, this.#capacity) - this.#tokens) / this.#perSecond) * 1_000);
  }
}

/** Samples how late the event loop runs its timers. A busy loop delays every request on this replica. */
export class EventLoopMonitor {
  readonly #histogram = monitorEventLoopDelay({ resolution: 10 });
  readonly #timer: NodeJS.Timeout;
  lagMs = 0;

  constructor() {
    this.#histogram.enable();
    this.#timer = setInterval(() => {
      // The histogram includes its own 10 ms sampling interval.
      this.lagMs = Math.max(0, this.#histogram.percentile(90) / 1e6 - 10);
      this.#histogram.reset();
    }, TUNING.admission.lagWindowMs);
    this.#timer.unref();
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#histogram.disable();
  }
}

export type AdmissionOptions = {
  flags: FeatureFlags;
  metrics: MetricsRegistry;
  lagMs: () => number;
  /** History queries waiting for a connection. */
  queriesWaiting: () => number;
  samplesPerSecond?: number;
};

export function createAdmission({ flags, metrics, lagMs, queriesWaiting, samplesPerSecond = TUNING.ingest.samplesPerSecond }: AdmissionOptions) {
  const bucket = new TokenBucket(samplesPerSecond, samplesPerSecond * TUNING.ingest.burstSeconds);
  const refuseRead = () => {
    if (!flags.admission) return;
    metrics.increment('shed.reads');
    throw new AppError('overloaded', 'History is paused while the system is under load', 2);
  };
  return {
    ingest(samples: number): void {
      if (!flags.admission) return;
      const waitMs = bucket.take(samples);
      if (waitMs === 0) return;
      metrics.increment('shed.ingest');
      throw new AppError('rate_limited', 'This replica is at its ingest limit', Math.ceil(waitMs / 1_000));
    },
    /** For reads the dashboard can do without for a few seconds. Checked first, because it costs nothing. */
    nonEssential(): void {
      if (lagMs() > TUNING.admission.maxLagMs) refuseRead();
    },
    /** Checked only when the cache has no answer, so cached history is still served while the database is behind. */
    historyQuery(): void {
      if (queriesWaiting() > TUNING.admission.maxQueriesWaiting) refuseRead();
    },
  };
}
export type Admission = ReturnType<typeof createAdmission>;
