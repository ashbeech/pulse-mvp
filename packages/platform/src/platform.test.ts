// Concept: unit tests for the security and measurement code every service depends on.
// They cover tampering, expiry, secret leakage and percentile maths.
import { describe, expect, it } from 'vitest';
import {
  createLogger,
  createSessionCodec,
  DatabaseEnvSchema,
  DEMO_ORGANISATIONS,
  demoMachines,
  hashAgentToken,
  hashPassword,
  loadConfig,
  mergeHistograms,
  MetricsRegistry,
  percentile,
  SESSION_LIFETIME_SECONDS,
  SessionEnvSchema,
  stableUuid,
  verifyPassword,
} from './index.ts';

const identity = {
  userId: stableUuid('user:test'),
  organisationId: DEMO_ORGANISATIONS[0].id,
  role: 'admin',
  isOperator: true,
} as const;

describe('session cookie', () => {
  const codec = createSessionCodec('a-secret-that-is-long-enough-for-tests');

  it('round-trips an identity and hides it from the browser', async () => {
    const cookie = await codec.seal(identity);
    expect(await codec.open(cookie)).toMatchObject(identity);
    const readable = cookie.split('.').map((part) => Buffer.from(part, 'base64url').toString('latin1')).join('');
    expect(readable).not.toContain(identity.organisationId);
  });

  it('rejects an altered cookie, another secret, junk and nothing', async () => {
    const cookie = await codec.seal(identity);
    const parts = cookie.split('.');
    const body = parts[3] ?? '';
    parts[3] = (body.startsWith('A') ? 'B' : 'A') + body.slice(1);
    expect(await codec.open(parts.join('.'))).toBeNull();
    expect(await createSessionCodec('a-different-secret-of-enough-length').open(cookie)).toBeNull();
    expect(await codec.open('junk')).toBeNull();
    expect(await codec.open(undefined)).toBeNull();
  });

  it('expires', async () => {
    const start = new Date('2026-12-27T09:00:00Z');
    const after = (seconds: number) => new Date(start.getTime() + seconds * 1_000);
    const cookie = await codec.seal(identity, start);
    expect((await codec.open(cookie, start))?.expiresAt).toEqual(after(SESSION_LIFETIME_SECONDS));
    expect(await codec.open(cookie, after(SESSION_LIFETIME_SECONDS + 1))).toBeNull();
  });
});

describe('credentials', () => {
  it('verifies the right password only, and salts each hash', async () => {
    const [first, second] = await Promise.all([hashPassword('correct horse'), hashPassword('correct horse')]);
    expect(first).not.toBe(second);
    expect(await verifyPassword('correct horse', first)).toBe(true);
    expect(await verifyPassword('wrong horse', first)).toBe(false);
    expect(await verifyPassword('correct horse', 'not-a-hash')).toBe(false);
  });

  it('hashes agent tokens the same way every time', () => {
    expect(hashAgentToken('abc')).toBe(hashAgentToken('abc'));
    expect(hashAgentToken('abc')).not.toContain('abc');
  });
});

describe('config', () => {
  it('names the bad variable without printing its value', () => {
    expect(() => loadConfig(SessionEnvSchema, { SESSION_SECRET: 'tiny-secret' })).toThrow(/SESSION_SECRET/);
    expect(() => loadConfig(SessionEnvSchema, { SESSION_SECRET: 'tiny-secret' })).not.toThrow(/tiny-secret/);
  });

  it('applies defaults and converts numbers', () => {
    const url = 'postgres://pulse:x@localhost:5432/pulse';
    expect(loadConfig(DatabaseEnvSchema, { DATABASE_URL: url }).DATABASE_POOL_MAX).toBe(10);
    expect(loadConfig(DatabaseEnvSchema, { DATABASE_URL: url, DATABASE_POOL_MAX: '4' }).DATABASE_POOL_MAX).toBe(4);
  });
});

describe('logger', () => {
  it('redacts credentials', () => {
    const lines: string[] = [];
    const logger = createLogger('test', { write: (line) => void lines.push(line) });
    logger.info({ password: 'hunter2', user: { token: 'secret-token' } }, 'login');
    expect(lines.join('')).toContain('[redacted]');
    expect(lines.join('')).not.toMatch(/hunter2|secret-token/);
  });
});

describe('metrics', () => {
  const record = (values: number[]) => {
    const registry = new MetricsRegistry();
    values.forEach((value) => registry.observe('latency', value));
    return registry.snapshot().histograms['latency']!;
  };

  it('counts, and reads gauges at scrape time', () => {
    const registry = new MetricsRegistry();
    let connections = 1;
    registry.gauge('sse', () => connections);
    registry.increment('requests');
    registry.increment('requests', 2);
    connections = 5;
    expect(registry.snapshot()).toMatchObject({ counters: { requests: 3 }, gauges: { sse: 5 } });
  });

  it('merges replicas into the percentile of all requests, not an average of percentiles', () => {
    const busy = record(new Array<number>(990).fill(8));
    const slow = record(new Array<number>(10).fill(900));
    const averaged = (percentile(busy, 0.95)! + percentile(slow, 0.95)!) / 2;
    expect(percentile(mergeHistograms([busy, slow]), 0.95)).toBeLessThanOrEqual(10);
    expect(averaged).toBeGreaterThan(400);
  });

  it('handles an empty histogram and values above the last bucket', () => {
    expect(percentile(mergeHistograms([]), 0.95)).toBeNull();
    expect(percentile(record([60_000]), 0.95)).toBe(10_000);
  });
});

describe('demo fleet', () => {
  it('has 1,000 unique machines, split 700 and 300, with stable ids', () => {
    const [acme, globex] = DEMO_ORGANISATIONS.map(demoMachines);
    expect([acme?.length, globex?.length]).toEqual([700, 300]);
    expect(new Set([...acme!, ...globex!].map((machine) => machine.id)).size).toBe(1_000);
    expect(demoMachines(DEMO_ORGANISATIONS[0])).toEqual(acme);
  });
});
