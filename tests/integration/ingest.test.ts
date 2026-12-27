// Concept: prove the promises of the ingest transaction against real Postgres.
// Requests go through the full Fastify app, including authentication and validation.
import { afterAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { machineLatest, outboxEvents, telemetrySamples } from '@pulse/database';
import type { TelemetrySample } from '@pulse/contracts';
import { buildApp } from '@pulse/api';
import { openTestDatabase, TEST_SEED } from './test-database.ts';
import { freshMachine, globexMachine, sampleFor, silentLogger } from './helpers.ts';

const database = await openTestDatabase('ingest');
const { db } = database;
const app = buildApp({ database, logger: silentLogger, internalToken: 'integration-internal-token' });
afterAll(async () => {
  await app.close();
  await database.close();
});

async function send(samples: TelemetrySample[], token: string = TEST_SEED.agentTokens.acme) {
  const response = await app.inject({
    method: 'POST', url: '/api/ingest/telemetry', headers: { authorization: `Bearer ${token}` }, payload: { samples },
  });
  return { status: response.statusCode, body: response.json() };
}
const stored = (sample: TelemetrySample) =>
  db.$count(telemetrySamples, and(eq(telemetrySamples.machineId, sample.machineId), eq(telemetrySamples.sequence, sample.sequence)));
const eventsFor = (machineId: string) => db.$count(outboxEvents, sql`${outboxEvents.event}->>'machineId' = ${machineId}`);
const latest = async (machineId: string) => (await db.select().from(machineLatest).where(eq(machineLatest.machineId, machineId)))[0]!;

describe('ingest', () => {
  it('stores the sample, moves current state forward and records one event', async () => {
    const sample = sampleFor(freshMachine(), { cpuPercent: 61.5 });
    expect(await send([sample])).toEqual({ status: 200, body: { accepted: 1, duplicates: 0, stale: 0 } });
    expect(await latest(sample.machineId)).toMatchObject({ sequence: sample.sequence, cpuPercent: 61.5, status: 'online' });
    expect(await eventsFor(sample.machineId)).toBe(1);
  });

  it('stores a duplicate once, whether it repeats in one batch or in a later one', async () => {
    const sample = sampleFor(freshMachine());
    expect((await send([sample, sample])).body).toEqual({ accepted: 1, duplicates: 1, stale: 0 });
    expect((await send([sample])).body).toEqual({ accepted: 0, duplicates: 1, stale: 0 });
    expect(await stored(sample)).toBe(1);
    expect(await eventsFor(sample.machineId)).toBe(1);
  });

  it('keeps a late sample in history but never lets it replace newer state', async () => {
    const machineId = freshMachine();
    const older = sampleFor(machineId, { cpuPercent: 10 });
    const newer = sampleFor(machineId, { cpuPercent: 77 });
    await send([newer]);
    expect((await send([older])).body).toEqual({ accepted: 1, duplicates: 0, stale: 1 });
    expect(await stored(older)).toBe(1);
    expect(await latest(machineId)).toMatchObject({ sequence: newer.sequence, cpuPercent: 77 });
  });

  it('accepts several samples for one machine in any order', async () => {
    const machineId = freshMachine();
    const [first, second, third] = [sampleFor(machineId), sampleFor(machineId), sampleFor(machineId)];
    expect((await send([third, first, second])).body.accepted).toBe(3);
    expect((await latest(machineId)).sequence).toBe(third.sequence);
  });

  it('leaves nothing behind when the transaction fails at the last step', async () => {
    const machineId = freshMachine();
    const before = await latest(machineId);
    const sample = sampleFor(machineId);
    await db.execute(sql`alter table outbox_events add constraint test_block_inserts check (false) not valid`);
    try {
      const response = await send([sample]);
      expect(response).toEqual({ status: 500, body: { error: 'internal', message: 'Something went wrong' } });
    } finally {
      await db.execute(sql`alter table outbox_events drop constraint test_block_inserts`);
    }
    expect(await stored(sample)).toBe(0);
    expect(await latest(machineId)).toEqual(before);
    expect(await eventsFor(machineId)).toBe(0);
  });

  it('survives overlapping batches sent at the same time in different orders', async () => {
    const samples = Array.from({ length: 40 }, () => sampleFor(freshMachine()));
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => send(i % 2 === 0 ? samples : [...samples].reverse())),
    );
    expect(results.every((result) => result.status === 200)).toBe(true);
    expect(results.reduce((sum, result) => sum + result.body.accepted, 0)).toBe(40);
  });
});

describe('ingest security', () => {
  it("refuses the whole batch when it names another tenant's machine", async () => {
    const own = sampleFor(freshMachine());
    const foreign = sampleFor(globexMachine);
    expect((await send([own, foreign])).status).toBe(403);
    expect([await stored(own), await stored(foreign)]).toEqual([0, 0]);
    expect((await send([foreign], TEST_SEED.agentTokens.globex)).status).toBe(200);
  });

  it('refuses a missing or unknown token, and an invalid batch', async () => {
    const sample = sampleFor(freshMachine());
    expect((await send([sample], 'not-a-real-token')).status).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/ingest/telemetry', payload: { samples: [sample] } })).statusCode).toBe(401);
    expect(await send([{ ...sample, cpuPercent: 140 }])).toEqual({
      status: 400, body: { error: 'invalid_request', message: 'Invalid value at samples.0.cpuPercent' },
    });
  });

  it('keeps metrics behind the internal token', async () => {
    expect((await app.inject('/internal/metrics')).statusCode).toBe(401);
    const allowed = await app.inject({ url: '/internal/metrics', headers: { 'x-internal-token': 'integration-internal-token' } });
    expect(allowed.json().counters['ingest.accepted']).toBeGreaterThan(0);
  });
});
