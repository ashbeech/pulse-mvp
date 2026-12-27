// Concept: prove at-least-once delivery with idempotent consumers, using real Postgres and Redis.
// Each test runs the relay and consumers one step at a time, so there are no timing guesses.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { alerts, machineLatest, outboxEvents, telemetrySamples } from '@pulse/database';
import type { PulseEvent, TelemetrySample } from '@pulse/contracts';
import { MetricsRegistry, type Redis } from '@pulse/platform';
import {
  Consumer, consumerLag, createAlertConsumer, createFanout, outboxStatus, relayOnce, deleteInBatches, sweepOffline, type StreamEntry,
} from '@pulse/worker';
import { openTestDatabase } from './test-database.ts';
import { acme, freshMachine, globex, sampleFor, silentLogger, telemetryEvent, testRedis } from './helpers.ts';

const database = await openTestDatabase('pipeline');
const { db } = database;
afterAll(() => database.close());

let env: Awaited<ReturnType<typeof testRedis>>;
beforeEach(async () => {
  await db.delete(outboxEvents);
  env = await testRedis();
});
afterEach(() => env.close());

const queue = (events: PulseEvent[]) => db.insert(outboxEvents).values(events.map((event) => ({ organisationId: event.organisationId, event })));
const publish = async (events: PulseEvent[]) => {
  for (const event of events) await env.redis.xadd(env.keys.events, '*', 'event', JSON.stringify(event));
};
const asEntries = (events: PulseEvent[]): StreamEntry[] => events.map((event, i) => ({ id: `${i + 1}-0`, event }));
const alertsFor = (machineId: string) => db.select().from(alerts).where(eq(alerts.machineId, machineId));

/** A machine above the CPU limit for `count` readings, three seconds apart. */
function breach(machineId: string, count: number, cpuPercent = 97, startAt = Date.now() + 3_600_000): TelemetrySample[] {
  return Array.from({ length: count }, (_, i) => sampleFor(machineId, { sequence: startAt + i * 3_000, cpuPercent }));
}

async function consumer(group: string, handle: (entries: StreamEntry[]) => Promise<void>, prepare?: (from: Date) => Promise<void>) {
  const metrics = new MetricsRegistry();
  const redis: Redis = await env.connect(100);
  return {
    metrics,
    consumer: new Consumer({
      group, name: 'test', redis, keys: env.keys, logger: silentLogger, metrics, handle, blockMs: 50,
      probe: () => db.execute(sql`select 1`), ...(prepare ? { prepare } : {}),
    }),
  };
}

describe('outbox relay', () => {
  it('publishes in order, then empties the outbox', async () => {
    const machineId = freshMachine();
    const events = breach(machineId, 3).map((sample) => telemetryEvent(sample));
    await queue(events);
    expect((await outboxStatus(db)).depth).toBe(3);
    expect(await relayOnce(db, env.redis, env.keys)).toBe(3);
    expect((await outboxStatus(db)).depth).toBe(0);
    const published = await env.redis.xrange(env.keys.events, '-', '+');
    expect(published.map(([, fields]) => JSON.parse(fields[1]!).eventId)).toEqual(events.map((event) => event.eventId));
  });

  it('keeps every row when Redis is unreachable', async () => {
    await queue([telemetryEvent(sampleFor(freshMachine()))]);
    const broken = await env.connect();
    broken.disconnect();
    await expect(relayOnce(db, broken, env.keys)).rejects.toThrow();
    expect((await outboxStatus(db)).depth).toBe(1);
  });

  it('never publishes a row twice when two relays run together', async () => {
    const machineId = freshMachine();
    await queue(Array.from({ length: 900 }, () => telemetryEvent(sampleFor(machineId))));
    const second = await env.connect();
    const counts = await Promise.all([relayOnce(db, env.redis, env.keys), relayOnce(db, second, env.keys)]);
    while ((await relayOnce(db, env.redis, env.keys)) > 0);
    expect(counts.reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
    expect(await env.redis.xlen(env.keys.events)).toBe(900);
  });
});

describe('alert consumer', () => {
  it('opens one alert and one event, and redelivery has no second effect', async () => {
    const machineId = freshMachine();
    const entries = asEntries(breach(machineId, 8).map((sample) => telemetryEvent(sample)));
    const alertConsumer = createAlertConsumer(db, new MetricsRegistry());
    await alertConsumer.handle(entries);
    await alertConsumer.handle(entries);
    // A restarted worker has no memory, so this also tests the database constraint.
    await createAlertConsumer(db, new MetricsRegistry()).handle(entries);
    expect(await alertsFor(machineId)).toHaveLength(1);
    expect(await db.$count(outboxEvents, sql`${outboxEvents.event}->>'type' = 'alert.opened'`)).toBe(1);
  });

  it('resolves after sustained recovery', async () => {
    const machineId = freshMachine();
    const high = breach(machineId, 8);
    const low = breach(machineId, 8, 30, high.at(-1)!.sequence + 3_000);
    await createAlertConsumer(db, new MetricsRegistry()).handle(asEntries([...high, ...low].map((s) => telemetryEvent(s))));
    const [alert] = await alertsFor(machineId);
    expect(alert?.resolvedAt).toEqual(new Date(low[5]!.measuredAt));
  });

  it('evaluates a batch again when the database write fails', async () => {
    const machineId = freshMachine();
    const entries = asEntries(breach(machineId, 8).map((sample) => telemetryEvent(sample)));
    const alertConsumer = createAlertConsumer(db, new MetricsRegistry());
    await db.execute(sql`alter table alerts add constraint test_block_inserts check (false) not valid`);
    try {
      await expect(alertConsumer.handle(entries)).rejects.toThrow();
    } finally {
      await db.execute(sql`alter table alerts drop constraint test_block_inserts`);
    }
    await alertConsumer.handle(entries);
    expect(await alertsFor(machineId)).toHaveLength(1);
  });

  it('remembers a breach that began before a restart', async () => {
    const machineId = freshMachine();
    const now = Date.now();
    const samples = Array.from({ length: 7 }, (_, i) => sampleFor(machineId, { sequence: now - 18_000 + i * 3_000, cpuPercent: 97 }));
    const [last, ...earlier] = [samples.at(-1)!, ...samples.slice(0, -1)];
    await db.insert(telemetrySamples).values(
      earlier.map((s) => ({ ...s, organisationId: acme.id, measuredAt: new Date(s.measuredAt), receivedAt: new Date(s.measuredAt) })),
    );
    const restarted = createAlertConsumer(db, new MetricsRegistry());
    await restarted.prepare(new Date(now - 1_000));
    expect(await alertsFor(machineId)).toHaveLength(0);
    await restarted.handle(asEntries([telemetryEvent(last)]));
    expect(await alertsFor(machineId)).toHaveLength(1);
  });
});

describe('consumer group', () => {
  it('gives every event to both groups and continues after a crash without losing any', async () => {
    const events = breach(freshMachine(), 5).map((sample) => telemetryEvent(sample));
    await publish(events);
    const seen: Record<string, string[]> = { a: [], b: [] };
    const collect = (name: string) => async (entries: StreamEntry[]) => void seen[name]!.push(...entries.map((e) => e.event.eventId));

    // Reads but never acknowledges, like a process killed halfway through a batch.
    await env.redis.xgroup('CREATE', env.keys.events, 'a', '0');
    await env.redis.xreadgroup('GROUP', 'a', 'test', 'COUNT', 3, 'STREAMS', env.keys.events, '>');
    expect(await consumerLag(env.redis, env.keys)).toEqual({ a: 5 });

    for (const name of ['a', 'b']) {
      const { consumer: reader } = await consumer(name, collect(name));
      for (let i = 0; i < 4; i += 1) await reader.poll();
    }
    const expected = events.map((event) => event.eventId);
    expect(seen).toEqual({ a: expected, b: expected });
    expect(await consumerLag(env.redis, env.keys)).toEqual({ a: 0, b: 0 });
  });

  it('moves a bad event aside and still processes the rest', async () => {
    const events = breach(freshMachine(), 3).map((sample) => telemetryEvent(sample));
    await publish([events[0]!]);
    await env.redis.xadd(env.keys.events, '*', 'event', '{"not":"an event"}');
    await publish(events.slice(1));
    const done: string[] = [];
    const { consumer: reader, metrics } = await consumer('a', async (entries) => {
      if (entries.some((entry) => entry.event.eventId === events[1]!.eventId)) throw new Error('cannot process this one');
      done.push(...entries.map((entry) => entry.event.eventId));
    });
    await reader.poll();
    expect(done).toEqual([events[0]!.eventId, events[2]!.eventId]);
    expect(await env.redis.xlen(env.keys.deadLetters)).toBe(2);
    expect(metrics.snapshot().counters['consumer.a.dead_lettered']).toBe(2);
    expect(await consumerLag(env.redis, env.keys)).toEqual({ a: 0 });
  });

  it('keeps events when the database is down, instead of dead-lettering them', async () => {
    await publish([telemetryEvent(sampleFor(freshMachine()))]);
    let down = true;
    const handled: StreamEntry[] = [];
    const reader = new Consumer({
      group: 'a', name: 'test', redis: await env.connect(100), keys: env.keys, logger: silentLogger, metrics: new MetricsRegistry(), blockMs: 50,
      handle: async (entries) => { if (down) throw new Error('down'); handled.push(...entries); },
      probe: async () => { if (down) throw new Error('down'); },
    });
    await expect(reader.poll()).rejects.toThrow('down');
    down = false;
    await reader.poll();
    expect(handled).toHaveLength(1);
    expect(await env.redis.xlen(env.keys.deadLetters)).toBe(0);
  });

  it('recreates its group when Redis comes back empty', async () => {
    const handled: StreamEntry[] = [];
    const { consumer: reader } = await consumer('a', async (entries) => void handled.push(...entries));
    await reader.poll();
    await env.redis.del(env.keys.events);
    await publish([telemetryEvent(sampleFor(freshMachine()))]);
    await expect(reader.poll()).rejects.toThrow();
    for (let i = 0; i < 2; i += 1) await reader.poll();
    expect(handled).toHaveLength(1);
  });
});

describe('fanout', () => {
  it("keeps each organisation's events on its own stream and channel", async () => {
    const subscriber = await env.connect();
    const received: { channel: string; events: { id: string; event: PulseEvent }[] }[] = [];
    subscriber.on('message', (channel: string, text: string) => received.push({ channel, events: JSON.parse(text) }));
    await subscriber.subscribe(env.keys.organisationChannel(acme.id), env.keys.organisationChannel(globex.id));

    const ours = telemetryEvent(sampleFor(freshMachine()));
    const theirs = telemetryEvent(sampleFor(freshMachine()), globex.id);
    await createFanout(env.redis, env.keys)(asEntries([ours, theirs]));

    const stream = await env.redis.xrange(env.keys.organisationStream(acme.id), '-', '+');
    expect(stream).toHaveLength(1);
    await expect.poll(() => received.length).toBe(2);
    const acmeMessage = received.find((message) => message.channel === env.keys.organisationChannel(acme.id))!;
    expect(acmeMessage.events).toEqual([{ id: stream[0]![0], event: ours }]);
  });
});

describe('sweeps', () => {
  it('marks a silent machine offline once, with the event in the same transaction', async () => {
    const [silent, talking] = [freshMachine(), freshMachine()];
    await db.update(machineLatest).set({ receivedAt: new Date() });
    await db.update(machineLatest).set({ receivedAt: sql`now() - interval '20 seconds'` }).where(eq(machineLatest.machineId, silent));
    expect(await sweepOffline(db)).toBe(1);
    expect(await sweepOffline(db)).toBe(0);
    const status = async (id: string) => (await db.select().from(machineLatest).where(eq(machineLatest.machineId, id)))[0]!;
    expect([(await status(silent)).status, (await status(talking)).status]).toEqual(['offline', 'online']);
    const [row] = await db.select().from(outboxEvents);
    expect(row?.event).toMatchObject({ type: 'machine.offline', machineId: silent, sequence: (await status(silent)).sequence });
  });

  it('deletes expired samples with an unusual time in batches, and keeps the rest', async () => {
    const machineId = freshMachine();
    const rows = Array.from({ length: 25 }, (_, i) => ({
      ...sampleFor(machineId, { sequence: i + 1 }), organisationId: acme.id, measuredAt: new Date('2019-01-01T00:00:00Z'),
      receivedAt: new Date(Date.now() - 3 * 3_600_000),
    }));
    await db.insert(telemetrySamples).values(rows);
    expect(await deleteInBatches(db, 'telemetry_samples_default', 'received_at', 2.5 * 3_600_000, 10)).toBe(25);
    expect(await db.$count(telemetrySamples, and(eq(telemetrySamples.machineId, machineId)))).toBeGreaterThan(200);
  });
});
