// Concept: cache-aside. Look in Redis, and on a miss load from Postgres and store the result.
// Redis is optional here: any Redis error counts as a miss, so an outage makes reads slower but not broken.
import type { FeatureFlags } from '@pulse/contracts';
import type { MetricsRegistry, Redis, RedisKeys } from '@pulse/platform';
import { SingleFlight } from './coalesce.ts';
import type { CacheEntry } from './keys.ts';

export type CacheOptions = { redis: Redis; keys: RedisKeys; metrics: MetricsRegistry; flags: FeatureFlags };

export class JsonCache {
  readonly #options: CacheOptions;
  readonly #flights = new SingleFlight();

  constructor(options: CacheOptions) {
    this.#options = options;
  }

  /**
   * Returns JSON text, ready to send. Skipping the parse and stringify saves most of the CPU time of a hit.
   * `store` can refuse to cache a value that is valid now but should not be reused.
   */
  async json<T>(entry: CacheEntry, load: () => Promise<T>, store: (value: T) => boolean = () => true): Promise<string> {
    const { flags, metrics } = this.#options;
    const read = () => this.#read(entry, load, store);
    if (!flags.coalescing) return read();
    const { value, shared } = await this.#flights.run(`${entry.organisationId}:${entry.name}`, read);
    if (shared) metrics.increment('cache.coalesced');
    return value;
  }

  async #read<T>(entry: CacheEntry, load: () => Promise<T>, store: (value: T) => boolean): Promise<string> {
    const { redis, keys, metrics, flags } = this.#options;
    const key = keys.cache(entry.organisationId, entry.name);
    if (flags.cache) {
      const held = await redis.get(key).catch(() => {
        metrics.increment('cache.errors');
        return null;
      });
      metrics.increment(held === null ? 'cache.misses' : 'cache.hits');
      if (held !== null) return held;
    }
    const value = await load();
    const text = JSON.stringify(value);
    if (flags.cache && store(value)) {
      // A little randomness stops many keys from expiring at the same moment.
      const ttl = Math.round(entry.ttlMs * (1 + Math.random() * 0.1));
      redis.set(key, text, 'PX', ttl).catch(() => metrics.increment('cache.errors'));
    }
    return text;
  }
}
