// Concept: prove that caching and load shedding protect Postgres without mixing tenants.
// The query counter measures real database statements.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FleetHistorySchema, FleetSnapshotSchema } from '@pulse/contracts';
import { INTERNAL_TOKEN, startTestApp, type TestApp } from './test-app.ts';
import { TEST_SEED } from './test-database.ts';
import { freshMachine, globexMachine, sampleFor } from './helpers.ts';

let app: TestApp;
let acme: string;
let globex: string;
beforeAll(async () => {
  app = await startTestApp('protection', { samplesPerSecond: 50 });
  [acme, globex] = await Promise.all([app.login('viewer@acme.example'), app.login('viewer@globex.example')]);
});
afterAll(() => app.stop());

const queries = () => app.metrics.snapshot().counters['db.queries'] ?? 0;
const setFlags = (flags: object, token = INTERNAL_TOKEN) =>
  fetch(`${app.url}/internal/flags`, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-internal-token': token }, body: JSON.stringify(flags) });
const clearCache = async () => {
  const keys = await app.redis.keys(`${app.keys.cache('*', '*')}`);
  if (keys.length > 0) await app.redis.del(...keys);
};
/** 60 people opening the same page at once. Returns the number of database statements it took. */
async function stampede(cookie: string): Promise<number> {
  await clearCache();
  const before = queries();
  const statuses = await Promise.all(Array.from({ length: 60 }, async () => (await app.get('/api/fleet/history?range=15m', cookie)).status));
  expect(new Set(statuses)).toEqual(new Set([200]));
  return queries() - before;
}

describe('stampede', () => {
  it('needs one query with coalescing, and one per request without any protection', async () => {
    expect(await stampede(acme)).toBe(1);
    await setFlags({ cache: false, coalescing: false, admission: false });
    expect(await stampede(acme)).toBe(60);
    await setFlags({ cache: true, coalescing: true, admission: true });
  });

  it('answers the next request from the cache, and never from another tenant', async () => {
    await clearCache();
    const read = async (cookie: string) => FleetHistorySchema.parse(await (await app.get('/api/fleet/history?range=1h', cookie)).json());
    const ours = await read(acme);
    const before = queries();
    expect(await read(acme)).toEqual(ours);
    expect(queries()).toBe(before);
    const theirs = await read(globex);
    expect(queries()).toBe(before + 1);
    expect([ours.points[3]!.samples % 700, theirs.points[3]!.samples % 300]).toEqual([0, 0]);
  });
});

describe('admission', () => {
  it('answers 429 with Retry-After when ingest goes over its budget', async () => {
    const machineId = freshMachine();
    const send = () =>
      fetch(`${app.url}/api/ingest/telemetry`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TEST_SEED.agentTokens.acme}` },
        body: JSON.stringify({ samples: Array.from({ length: 80 }, () => sampleFor(machineId)) }),
      });
    expect((await send()).status).toBe(200);
    const refused = await send();
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('sheds history while reports are queued, but keeps ingest, the snapshot and cached history working', async () => {
    await clearCache();
    expect((await app.get('/api/fleet/history?range=1h', acme)).status).toBe(200);
    // Takes both reporting connections for half a second and adds a queue behind them.
    const slow = Array.from({ length: 12 }, () => app.reporting.pool.query('select pg_sleep(0.1)'));
    const startedAt = Date.now();
    const [history, cached, snapshot, ingest] = await Promise.all([
      app.get('/api/fleet/history?range=2h', acme), app.get('/api/fleet/history?range=1h', acme), app.get('/api/fleet/snapshot', acme),
      fetch(`${app.url}/api/ingest/telemetry`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TEST_SEED.agentTokens.globex}` },
        body: JSON.stringify({ samples: [sampleFor(globexMachine)] }),
      }),
    ]);
    expect([history.status, history.headers.get('retry-after')]).toEqual([503, '2']);
    // 429 is possible here, because an earlier test used up the ingest budget. Either way it did not wait for a report.
    expect([cached.status, snapshot.status, [200, 429].includes(ingest.status)]).toEqual([200, 200, true]);
    expect(Date.now() - startedAt).toBeLessThan(500);
    await Promise.all(slow);
    expect((await app.get('/api/fleet/history?range=2h', acme)).status).toBe(200);
  });

  it('changes flags only with the internal token', async () => {
    expect((await setFlags({ cache: false, coalescing: false, admission: false }, 'wrong')).status).toBe(401);
    expect((await setFlags({ cache: false })).status).toBe(400);
  });
});

it('keeps serving reads when Redis is gone', async () => {
  app.redis.disconnect();
  const [snapshot, history] = await Promise.all([app.get('/api/fleet/snapshot', globex), app.get('/api/fleet/history?range=1h', globex)]);
  expect([snapshot.status, history.status]).toEqual([200, 200]);
  expect(FleetSnapshotSchema.parse(await snapshot.json()).cursor).toBeNull();
  await app.redis.connect();
});
