// Concept: small builders shared by the integration tests.
// Each test uses its own machines and its own Redis prefix, so the order of tests does not matter.
import { randomUUID } from 'node:crypto';
import { EVENT_SCHEMA_VERSION, type PulseEvent, type TelemetrySample } from '@pulse/contracts';
import { createLogger, createRedis, DEMO_ORGANISATIONS, demoMachines, redisKeys, whenReady, type Redis } from '@pulse/platform';

export const [acme, globex] = DEMO_ORGANISATIONS;
const machines = { acme: demoMachines(acme), globex: demoMachines(globex) };
let next = 10;
/** An Acme machine no other test in this file uses. */
export const freshMachine = () => machines.acme[next++]!.id;
export const globexMachine = machines.globex[0]!.id;

let clock = Date.now() + 60_000;
export const nextSequence = () => (clock += 1_000);

export function sampleFor(machineId: string, change: Partial<TelemetrySample> = {}): TelemetrySample {
  const sequence = change.sequence ?? nextSequence();
  return {
    machineId,
    sequence,
    measuredAt: new Date(sequence).toISOString(),
    cpuPercent: 40,
    memoryPercent: 50,
    diskPercent: 60,
    networkLatencyMs: 10,
    packetLossPercent: 0,
    uptimeSeconds: 100,
    ...change,
  };
}

export function telemetryEvent(sample: TelemetrySample, organisationId: string = acme.id): PulseEvent {
  return {
    eventId: randomUUID(),
    schemaVersion: EVENT_SCHEMA_VERSION,
    type: 'telemetry.received',
    organisationId,
    machineId: sample.machineId,
    sequence: sample.sequence,
    occurredAt: sample.measuredAt,
    payload: sample,
  };
}

export const silentLogger = createLogger('test', { write: () => {} });
export const redisUrl = `redis://127.0.0.1:${process.env['REDIS_PORT'] ?? '56379'}`;

export async function testRedis() {
  const keys = redisKeys(`pulse-test:${randomUUID()}`);
  const open: Redis[] = [];
  const connect = async (blockingMs?: number) => {
    const redis = createRedis({ url: redisUrl, logger: silentLogger, ...(blockingMs ? { blockingMs } : {}) });
    open.push(redis);
    await whenReady(redis);
    return redis;
  };
  const redis = await connect();
  const close = async () => {
    const used = [keys.events, keys.deadLetters, ...DEMO_ORGANISATIONS.map((org) => keys.organisationStream(org.id))];
    await redis.del(...used);
    for (const connection of open) connection.disconnect();
  };
  return { redis, keys, connect, close };
}
