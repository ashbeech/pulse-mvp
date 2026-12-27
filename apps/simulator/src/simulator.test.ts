// Concept: tests for believable data and polite retries. A seeded generator makes every run identical.
// The sender uses a fake fetch, so nothing touches the network.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TelemetrySampleSchema, type TelemetrySample } from '@pulse/contracts';
import { MetricsRegistry, stableUuid, TUNING } from '@pulse/platform';
import { createFleet, SLOTS } from './fleet.ts';
import { ScenarioCommandSchema, Scenarios } from './scenarios.ts';
import { backoffDelay, newestPerMachine, Sender } from './sender.ts';
import { MachineSignal, seededRandom } from './signal.ts';

const START = Date.parse('2026-12-27T09:00:00Z');
const machineId = stableUuid('machine:test');
const series = (length: number, seed = 1) => {
  const signal = new MachineSignal(machineId, seededRandom(seed), START);
  return Array.from({ length }, (_, i) => signal.next(START + i * 3_000));
};

describe('signal', () => {
  it('always produces samples that pass the shared contract', () => {
    for (let seed = 0; seed < 50; seed += 1) {
      for (const sample of series(100, seed)) expect(TelemetrySampleSchema.safeParse(sample).success).toBe(true);
    }
  });

  it('moves gradually and never reaches the CPU alert threshold by itself', () => {
    for (let seed = 0; seed < 50; seed += 1) {
      const cpu = series(500, seed).map((sample) => sample.cpuPercent);
      const largestStep = Math.max(...cpu.slice(1).map((value, i) => Math.abs(value - cpu[i]!)));
      expect(largestStep).toBeLessThan(10);
      expect(Math.max(...cpu)).toBeLessThan(TUNING.alerts.cpu.openAbove);
    }
  });

  it('is repeatable for one seed and different for another', () => {
    expect(series(20, 7)).toEqual(series(20, 7));
    expect(series(20, 7)).not.toEqual(series(20, 8));
  });

  it('keeps sequences rising within a millisecond and across a restart', () => {
    const first = new MachineSignal(machineId, seededRandom(1), START);
    const burst = Array.from({ length: 5 }, () => first.next(START).sequence);
    expect(new Set(burst).size).toBe(5);
    const restarted = new MachineSignal(machineId, seededRandom(1), START + 60_000);
    expect(restarted.next(START + 60_000).sequence).toBeGreaterThan(Math.max(...burst));
  });

  it('climbs past the alert threshold during a spike and comes back afterwards', () => {
    const signal = new MachineSignal(machineId, seededRandom(3), START);
    const during = Array.from({ length: 6 }, (_, i) => signal.next(START + i * 3_000, { cpuPercent: 97 }).cpuPercent);
    expect(during.at(-1)).toBeGreaterThan(95);
    const after = Array.from({ length: 6 }, (_, i) => signal.next(START + (6 + i) * 3_000).cpuPercent);
    expect(after.at(-1)).toBeLessThan(TUNING.alerts.cpu.closeBelow);
  });
});

describe('fleet', () => {
  it('spreads every machine across the slots exactly once', () => {
    const fleet = createFleet(START);
    const ids = fleet.flatMap((group) => group.slots.flat().map((machine) => machine.id));
    expect(fleet.every((group) => group.slots.length === SLOTS)).toBe(true);
    expect(new Set(ids).size).toBe(1_000);
    expect(ids).toHaveLength(1_000);
  });
});

describe('scenarios', () => {
  it('end by themselves, and on reset', () => {
    const scenarios = new Scenarios();
    scenarios.apply({ scenario: 'disconnect', machineIds: [machineId], seconds: 30 }, START);
    scenarios.apply({ scenario: 'flood', multiplier: 10, seconds: 30 }, START);
    expect(scenarios.isDisconnected(machineId, START + 29_000)).toBe(true);
    expect(scenarios.isDisconnected(machineId, START + 31_000)).toBe(false);
    expect(scenarios.multiplier(START + 31_000)).toBe(1);
    scenarios.apply({ scenario: 'reset' });
    expect(scenarios.multiplier(START + 1_000)).toBe(1);
  });

  it('refuse unknown commands and unlimited durations', () => {
    expect(ScenarioCommandSchema.safeParse({ scenario: 'explode' }).success).toBe(false);
    expect(ScenarioCommandSchema.safeParse({ scenario: 'flood', multiplier: 10, seconds: 99_999 }).success).toBe(false);
  });
});

describe('sender', () => {
  beforeEach(() => void vi.useFakeTimers({ now: START }));
  afterEach(() => void vi.useRealTimers());

  const sample = (id: string, sequence: number): TelemetrySample => ({ ...series(1)[0]!, machineId: id, sequence });
  const setup = (statuses: number[], headers: Record<string, string> = {}) => {
    const batches: TelemetrySample[][] = [];
    const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      batches.push(JSON.parse(String(init?.body)).samples);
      const status = statuses.shift() ?? 200;
      return new Response('{}', { status, headers: status === 200 ? {} : headers });
    });
    const metrics = new MetricsRegistry();
    const sender = new Sender({ url: 'http://test', token: 't', metrics, fetch: fetch as never, random: () => 0.5 });
    return { sender, batches, metrics };
  };

  it('keeps only the newest reading per machine after a 429, and waits as told', async () => {
    const { sender, batches } = setup([429], { 'retry-after': '2' });
    sender.enqueue([sample('a', 1), sample('b', 1)]);
    await vi.advanceTimersByTimeAsync(0);
    sender.enqueue([sample('a', 2)]);
    await sender.flush();
    expect(batches).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_500);
    await sender.flush();
    expect(batches[1]!.map((s) => [s.machineId, s.sequence])).toEqual([['a', 2], ['b', 1]]);
  });

  it('retries after a server error but not after a rejected batch', async () => {
    const { sender, batches, metrics } = setup([503, 200, 400]);
    sender.enqueue([sample('a', 1)]);
    await vi.advanceTimersByTimeAsync(1_000);
    await sender.flush();
    expect(batches).toHaveLength(2);
    sender.enqueue([sample('a', 2)]);
    await vi.advanceTimersByTimeAsync(10_000);
    await sender.flush();
    expect(batches).toHaveLength(3);
    expect(metrics.snapshot().counters['sender.rejected']).toBe(1);
  });

  it('never waits long enough to look offline', () => {
    for (let failures = 1; failures < 30; failures += 1) {
      expect(backoffDelay(failures, 60_000, () => 1)).toBeLessThanOrEqual(TUNING.simulator.maxRetryDelayMs);
    }
    expect(TUNING.simulator.maxRetryDelayMs * 2).toBeLessThan(TUNING.offline.afterMs);
  });

  it('collapses out-of-order samples to the newest', () => {
    expect(newestPerMachine([sample('a', 3), sample('a', 1), sample('b', 2)]).map((s) => s.sequence)).toEqual([3, 2]);
  });
});
