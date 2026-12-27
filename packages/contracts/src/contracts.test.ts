// Concept: contract testing. Valid payloads pass, and each kind of bad payload fails.
// These run without a database or network.
import { describe, expect, it } from 'vitest';
import {
  FleetSnapshotSchema,
  IngestBatchSchema,
  MAX_BATCH_SIZE,
  ControllableServiceSchema,
  PulseEventSchema,
  StartScenarioSchema,
  StreamCursorSchema,
  StreamMessageSchema,
  TelemetrySampleSchema,
  type TelemetrySample,
} from './index.ts';

const machineId = '0b7e4c1e-6f0a-4c39-9d0c-2f7a3f1f8a11';
const sample: TelemetrySample = {
  machineId,
  sequence: 1_798_300_000_000,
  measuredAt: '2026-12-27T15:00:00.000Z',
  cpuPercent: 42.5,
  memoryPercent: 61,
  diskPercent: 70,
  networkLatencyMs: 12.4,
  packetLossPercent: 0,
  uptimeSeconds: 3600,
};
const envelope = {
  eventId: '6c0d7a52-93f8-4a0e-8a6e-0d6b8f6f2c10',
  schemaVersion: 1,
  organisationId: '5f1f0a0e-2f0b-4f53-8a57-1c9f5d1f7b22',
  machineId,
  sequence: sample.sequence,
  occurredAt: sample.measuredAt,
};

describe('telemetry sample', () => {
  it('accepts a valid sample', () => {
    expect(TelemetrySampleSchema.parse(sample)).toEqual(sample);
  });

  it.each([
    ['CPU above 100', { cpuPercent: 100.1 }],
    ['negative memory', { memoryPercent: -1 }],
    ['NaN CPU', { cpuPercent: Number.NaN }],
    ['CPU sent as a string', { cpuPercent: '42' }],
    ['negative latency', { networkLatencyMs: -5 }],
    ['fractional sequence', { sequence: 1.5 }],
    ['sequence past the safe integer range', { sequence: Number.MAX_SAFE_INTEGER + 1 }],
    ['machine id that is not a UUID', { machineId: 'LON-WS-001' }],
    ['timestamp that is not ISO', { measuredAt: 'yesterday' }],
    ['organisation id supplied by the caller', { organisationId: envelope.organisationId }],
  ])('rejects %s', (_name, change) => {
    expect(TelemetrySampleSchema.safeParse({ ...sample, ...change }).success).toBe(false);
  });

  it('rejects a missing field', () => {
    const { cpuPercent: _removed, ...rest } = sample;
    expect(TelemetrySampleSchema.safeParse(rest).success).toBe(false);
  });
});

describe('ingest batch', () => {
  it('accepts a full batch and rejects an empty or oversized one', () => {
    const batchOf = (length: number) => ({ samples: Array.from({ length }, () => sample) });
    expect(IngestBatchSchema.safeParse(batchOf(MAX_BATCH_SIZE)).success).toBe(true);
    expect(IngestBatchSchema.safeParse(batchOf(0)).success).toBe(false);
    expect(IngestBatchSchema.safeParse(batchOf(MAX_BATCH_SIZE + 1)).success).toBe(false);
  });
});

describe('events', () => {
  it('uses the type to decide the payload shape', () => {
    const offline = { ...envelope, type: 'machine.offline', payload: { lastSeenAt: sample.measuredAt } };
    expect(PulseEventSchema.safeParse({ ...envelope, type: 'telemetry.received', payload: sample }).success).toBe(true);
    expect(PulseEventSchema.safeParse(offline).success).toBe(true);
    expect(PulseEventSchema.safeParse({ ...offline, payload: sample }).success).toBe(false);
  });

  it('rejects an unknown type, an unknown version and a missing tenant', () => {
    const event = { ...envelope, type: 'telemetry.received', payload: sample };
    const { organisationId: _removed, ...noTenant } = event;
    expect(PulseEventSchema.safeParse({ ...event, type: 'machine.exploded' }).success).toBe(false);
    expect(PulseEventSchema.safeParse({ ...event, schemaVersion: 2 }).success).toBe(false);
    expect(PulseEventSchema.safeParse(noTenant).success).toBe(false);
  });

  it('accepts only Redis Stream ids as cursors', () => {
    expect(StreamCursorSchema.safeParse('1798300000000-0').success).toBe(true);
    for (const bad of ['', '$', '-', '+', '1798300000000', '1-0 COUNT 1']) {
      expect(StreamCursorSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('accepts the three stream message kinds and rejects others', () => {
    expect(StreamMessageSchema.safeParse({ kind: 'status', status: 'degraded' }).success).toBe(true);
    expect(StreamMessageSchema.safeParse({ kind: 'resync', reason: 'cursor_expired' }).success).toBe(true);
    expect(StreamMessageSchema.safeParse({ kind: 'events', events: [] }).success).toBe(true);
    expect(StreamMessageSchema.safeParse({ kind: 'reload' }).success).toBe(false);
  });
});

describe('snapshot', () => {
  it('allows a null cursor, for when Redis is down', () => {
    const snapshot = { cursor: null, generatedAt: sample.measuredAt, machines: [], openAlerts: [] };
    expect(FleetSnapshotSchema.safeParse(snapshot).success).toBe(true);
  });
});

describe('lab commands', () => {
  it('cannot name a service or scenario outside the allowlist', () => {
    expect(ControllableServiceSchema.safeParse('redis').success).toBe(true);
    expect(ControllableServiceSchema.safeParse('postgres').success).toBe(false);
    expect(StartScenarioSchema.safeParse({ scenario: 'stop_postgres' }).success).toBe(false);
    expect(StartScenarioSchema.safeParse({ scenario: 'stop_redis', container: 'anything' }).success).toBe(false);
  });
});
