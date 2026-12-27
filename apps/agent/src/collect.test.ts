// Concept: the agent's readings must pass the same contract as everything else.
// This reads the real operating system, so it checks ranges and not exact values.
import { expect, it } from 'vitest';
import { EnrolRequestSchema, TelemetrySampleSchema } from '@pulse/contracts';
import { stableUuid } from '@pulse/platform';
import { Collector, describeMachine } from './collect.ts';

it('produces valid samples with rising sequences, and measures loss on its own requests', async () => {
  const collector = new Collector();
  collector.recordRequest(true, 12.34);
  collector.recordRequest(false, 5_000);
  const [first, second] = [await collector.sample(stableUuid('m')), await collector.sample(stableUuid('m'))];
  for (const sample of [first, second]) expect(TelemetrySampleSchema.safeParse(sample).error).toBeUndefined();
  expect(second!.sequence).toBeGreaterThan(first!.sequence);
  expect([first!.networkLatencyMs, first!.packetLossPercent]).toEqual([12.3, 50]);
  expect(first!.memoryPercent).toBeGreaterThan(0);
});

it('describes this machine in a form the server accepts', () => {
  expect(EnrolRequestSchema.safeParse(describeMachine('Desk')).error).toBeUndefined();
});
