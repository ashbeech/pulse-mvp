// Concept: coalescing must be safe. Readings replace each other, but alerts and offline events never do.
// Stream ids are compared as numbers, because comparing them as text gives wrong answers.
import { describe, expect, it } from 'vitest';
import type { PulseEvent } from '@pulse/contracts';
import { coalesce, compareIds, type LiveEntry } from './replay.ts';

const entry = (id: string, type: PulseEvent['type'], machineId: string, sequence: number) =>
  ({ id, event: { type, machineId, sequence } as PulseEvent }) satisfies LiveEntry;

describe('compareIds', () => {
  it('orders by time, then by sequence, as numbers', () => {
    expect(compareIds('1000-9', '1000-10')).toBeLessThan(0);
    expect(compareIds('999-0', '1000-0')).toBeLessThan(0);
    expect(compareIds('1000-2', '1000-2')).toBe(0);
  });
});

describe('coalesce', () => {
  it('keeps the newest reading per machine and every other event, in order', () => {
    const entries = [
      entry('1-0', 'telemetry.received', 'a', 1),
      entry('2-0', 'machine.offline', 'a', 1),
      entry('3-0', 'telemetry.received', 'b', 1),
      entry('4-0', 'alert.opened', 'a', 1),
      entry('5-0', 'telemetry.received', 'a', 2),
      entry('6-0', 'alert.resolved', 'a', 2),
    ];
    expect(coalesce(entries).map((e) => e.id)).toEqual(['2-0', '3-0', '4-0', '5-0', '6-0']);
  });

  it('keeps the newest by sequence when readings arrive out of order', () => {
    const entries = [entry('1-0', 'telemetry.received', 'a', 9), entry('2-0', 'telemetry.received', 'a', 3)];
    expect(coalesce(entries).map((e) => e.id)).toEqual(['1-0']);
  });
});
