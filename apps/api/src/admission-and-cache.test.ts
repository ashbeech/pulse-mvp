// Concept: the protection code is tested alone, with a fake clock and a fake Redis.
// The integration tests then check the same behaviour over HTTP.
import { describe, expect, it, vi } from 'vitest';
import { MetricsRegistry, redisKeys, type Redis } from '@pulse/platform';
import { JsonCache } from './cache/cache-aside.ts';
import { SingleFlight } from './cache/coalesce.ts';
import { cacheEntries } from './cache/keys.ts';
import { createAdmission, TokenBucket } from './middleware/admission.ts';

describe('token bucket', () => {
  it('admits a burst, refuses the rest, and says how long to wait', () => {
    const bucket = new TokenBucket(100, 200, 0);
    expect(bucket.take(200, 0)).toBe(0);
    expect(bucket.take(50, 0)).toBe(500);
    expect(bucket.take(50, 499)).toBeGreaterThan(0);
    expect(bucket.take(50, 500)).toBe(0);
  });

  it('never saves up more than its capacity', () => {
    const bucket = new TokenBucket(100, 200, 0);
    expect(bucket.take(201, 1_000_000)).toBeGreaterThan(-1);
    expect(bucket.take(200, 1_000_000)).toBe(0);
    expect(bucket.take(1, 1_000_000)).toBeGreaterThan(0);
  });
});

describe('admission', () => {
  const setup = (state = { lag: 0, waiting: 0 }) => {
    const flags = { cache: true, coalescing: true, admission: true };
    const metrics = new MetricsRegistry();
    return { state, flags, metrics, admission: createAdmission({ flags, metrics, lagMs: () => state.lag, queriesWaiting: () => state.waiting, samplesPerSecond: 100 }) };
  };

  it('sheds non-essential reads when the event loop or the database pool is behind', () => {
    const { admission, state, metrics } = setup();
    expect(() => admission.nonEssential()).not.toThrow();
    state.lag = 500;
    expect(() => admission.nonEssential()).toThrow(expect.objectContaining({ code: 'overloaded', retryAfterSeconds: 2 }));
    Object.assign(state, { lag: 0, waiting: 100 });
    expect(() => admission.nonEssential()).not.toThrow();
    expect(() => admission.historyQuery()).toThrow();
    expect(metrics.snapshot().counters['shed.reads']).toBe(2);
  });

  it('limits ingest by samples, not by requests, and can be switched off', () => {
    const { admission, flags } = setup();
    admission.ingest(200);
    expect(() => admission.ingest(100)).toThrow(expect.objectContaining({ code: 'rate_limited', retryAfterSeconds: 1 }));
    flags.admission = false;
    expect(() => admission.ingest(100_000)).not.toThrow();
  });
});

describe('single flight', () => {
  it('runs shared work once, and runs it again after a failure', async () => {
    const flights = new SingleFlight();
    const work = vi.fn(async () => { await Promise.resolve(); throw new Error('no'); });
    const results = await Promise.allSettled([flights.run('k', work), flights.run('k', work)]);
    expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected']);
    expect(work).toHaveBeenCalledTimes(1);
    await expect(flights.run('k', async () => 'yes')).resolves.toEqual({ value: 'yes', shared: false });
  });
});

describe('cache', () => {
  const setup = (redis: Partial<Record<'get' | 'set', unknown>>) => {
    const flags = { cache: true, coalescing: true, admission: true };
    const metrics = new MetricsRegistry();
    return { flags, metrics, cache: new JsonCache({ redis: redis as unknown as Redis, keys: redisKeys(), metrics, flags }) };
  };
  const entry = cacheEntries.snapshot('org-a');

  it('serves from the database when Redis fails', async () => {
    const down = vi.fn(async () => { throw new Error('down'); });
    const { cache, metrics } = setup({ get: down, set: down });
    expect(await cache.json(entry, async () => ({ ok: 1 }))).toBe('{"ok":1}');
    await Promise.resolve();
    expect(metrics.snapshot().counters).toMatchObject({ 'cache.misses': 1, 'cache.errors': 2 });
  });

  it('does not keep a value that the caller says must not be reused', async () => {
    const set = vi.fn(async () => 'OK');
    const { cache } = setup({ get: async () => null, set });
    await cache.json(entry, async () => ({ cursor: null }), (value) => value.cursor !== null);
    expect(set).not.toHaveBeenCalled();
  });

  it('gives each organisation its own key', async () => {
    const read: string[] = [];
    const { cache } = setup({ get: async (key: string) => { read.push(key); return null; }, set: async () => 'OK' });
    await Promise.all(['org-a', 'org-b'].map((org) => cache.json(cacheEntries.fleetHistory(org, '15m'), async () => org)));
    expect(new Set(read).size).toBe(2);
  });
});
