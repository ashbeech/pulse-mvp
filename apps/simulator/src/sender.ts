// Concept: a polite client. When the API answers 429 or fails, the sender waits with exponential backoff
// and jitter, then keeps only the newest reading per machine. Old readings are not worth a retry storm.
import { MAX_BATCH_SIZE, type TelemetrySample } from '@pulse/contracts';
import { TUNING, type MetricsRegistry } from '@pulse/platform';

const REQUEST_TIMEOUT_MS = 5_000;
const MAX_QUEUED = 5_000;

export type SenderOptions = { url: string; token: string; metrics: MetricsRegistry; fetch?: typeof fetch; random?: () => number };

/** Full jitter: a random wait up to a rising cap, so many agents do not retry at the same moment. */
export function backoffDelay(failures: number, retryAfterMs: number, random: () => number): number {
  const cap = Math.min(TUNING.simulator.maxRetryDelayMs, 250 * 2 ** failures);
  return Math.min(TUNING.simulator.maxRetryDelayMs, Math.max(retryAfterMs, 0) + random() * cap);
}

export function newestPerMachine(samples: TelemetrySample[]): TelemetrySample[] {
  const newest = new Map<string, TelemetrySample>();
  for (const sample of samples) {
    const held = newest.get(sample.machineId);
    if (!held || sample.sequence > held.sequence) newest.set(sample.machineId, sample);
  }
  return [...newest.values()];
}

export class Sender {
  readonly #options: Required<SenderOptions>;
  #queue: TelemetrySample[] = [];
  #sending = false;
  #failures = 0;
  #blockedUntil = 0;

  constructor(options: SenderOptions) {
    this.#options = { fetch: globalThis.fetch, random: Math.random, ...options };
  }

  enqueue(samples: TelemetrySample[]): void {
    this.#queue.push(...samples);
    if (this.#failures > 0 || this.#queue.length > MAX_QUEUED) this.#queue = newestPerMachine(this.#queue);
    void this.flush();
  }

  async flush(now = Date.now()): Promise<void> {
    if (this.#sending || now < this.#blockedUntil) return;
    this.#sending = true;
    try {
      while (this.#queue.length > 0) {
        const batch = this.#queue.splice(0, MAX_BATCH_SIZE);
        const retryAfterMs = await this.#send(batch);
        if (retryAfterMs !== null) {
          this.#failures += 1;
          this.#blockedUntil = Date.now() + backoffDelay(this.#failures, retryAfterMs, this.#options.random);
          this.#queue = newestPerMachine([...batch, ...this.#queue]);
          return;
        }
        this.#failures = 0;
      }
    } finally {
      this.#sending = false;
    }
  }

  /** Returns null when the batch is finished with, or the server's requested wait when it should be retried. */
  async #send(samples: TelemetrySample[]): Promise<number | null> {
    const { url, token, metrics } = this.#options;
    try {
      const response = await this.#options.fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ samples }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      await response.arrayBuffer();
      metrics.increment(`sender.status.${response.status}`);
      if (response.ok) {
        metrics.increment('sender.sent', samples.length);
        return null;
      }
      if (response.status === 429 || response.status >= 500) return Number(response.headers.get('retry-after') ?? 0) * 1_000;
      // Any other answer means the batch itself is wrong. Sending it again would never work.
      metrics.increment('sender.rejected', samples.length);
      return null;
    } catch {
      metrics.increment('sender.network_errors');
      return 0;
    }
  }
}
