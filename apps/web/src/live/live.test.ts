// Concept: the client half of "no gap, no duplicates". These tests repeat, reorder and drop events
// on purpose, and use a fake stream and fake timers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FleetSnapshot, PulseEvent, StreamMessage } from '@pulse/contracts';
import { RequestError } from '../api/client.ts';
import { EventBuffer, FLUSH_MS } from './event-buffer.ts';
import { applyEvents, applySnapshot, emptyLiveState, type LiveState } from './live-store.ts';
import { LiveClient, POLL_MS, reconnectDelay, SILENCE_MS } from './sse-client.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AT = '2026-12-27T15:00:00.000Z';
const reading = (machine: number, sequence: number, cpuPercent = 40) => ({
  machineId: id(machine), sequence, measuredAt: AT, cpuPercent, memoryPercent: 50, diskPercent: 60,
  networkLatencyMs: 10, packetLossPercent: 0, uptimeSeconds: 1,
});
const envelope = (machine: number, sequence: number) =>
  ({ eventId: id(sequence), schemaVersion: 1, organisationId: id(999), machineId: id(machine), sequence, occurredAt: AT }) as const;
const telemetry = (machine: number, sequence: number, cpu?: number): PulseEvent =>
  ({ ...envelope(machine, sequence), type: 'telemetry.received', payload: reading(machine, sequence, cpu) });
const offline = (machine: number, sequence: number): PulseEvent =>
  ({ ...envelope(machine, sequence), type: 'machine.offline', payload: { lastSeenAt: AT } });
const alert = (type: 'alert.opened' | 'alert.resolved', machine: number, alertId: number): PulseEvent => ({
  ...envelope(machine, 1), type,
  payload: { id: id(alertId), machineId: id(machine), rule: 'cpu_high', severity: 'critical', value: 96, openedAt: AT, resolvedAt: type === 'alert.opened' ? null : AT },
});
const snapshot = (cursor: string | null = '1-0', sequence = 10): FleetSnapshot => ({
  cursor, generatedAt: AT, openAlerts: [],
  machines: [1, 2].map((n) => ({
    machine: { id: id(n), hostname: `WS-${n}`, kind: 'workstation', os: 'Windows 11', location: 'London', cpuCores: 4, memoryGb: 8 },
    status: 'online', latest: reading(n, sequence),
  })),
});
const loaded = applySnapshot(emptyLiveState, snapshot());
const view = (state: LiveState, machine = 1) => state.machines[id(machine)]!;

describe('live store', () => {
  it('ignores repeated and late readings, and counts them', () => {
    const state = applyEvents(loaded, [telemetry(1, 12, 70), telemetry(1, 12, 70), telemetry(1, 11, 5)]);
    expect(view(state).latest?.cpuPercent).toBe(70);
    expect(state.staleIgnored).toBe(2);
  });

  it('changes only the machines named in the events', () => {
    const state = applyEvents(loaded, [telemetry(1, 12)]);
    expect(view(state, 2)).toBe(view(loaded, 2));
    expect(view(state, 1)).not.toBe(view(loaded, 1));
  });

  it('applies an offline event with an equal sequence, but not an older one', () => {
    expect(view(applyEvents(loaded, [offline(1, 10)])).health).toBe('offline');
    expect(view(applyEvents(loaded, [telemetry(1, 12), offline(1, 10)])).health).toBe('healthy');
    expect(view(applyEvents(loaded, [offline(1, 10), telemetry(1, 12)])).health).toBe('healthy');
  });

  it('opens and closes alerts once, however often the event repeats', () => {
    const open = applyEvents(loaded, [alert('alert.opened', 1, 50), alert('alert.opened', 1, 50)]);
    expect(view(open)).toMatchObject({ health: 'critical', openAlerts: [{ id: id(50) }] });
    expect(view(applyEvents(open, [alert('alert.resolved', 1, 50), alert('alert.resolved', 1, 50)])).health).toBe('healthy');
  });

  it('keeps a newer reading when an older snapshot arrives', () => {
    const state = applySnapshot(applyEvents(loaded, [telemetry(1, 20, 66)]), snapshot());
    expect(view(state).latest?.cpuPercent).toBe(66);
  });
});

describe('with timers', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('applies many events in one update, keeping the newest reading per machine', () => {
    const applied: PulseEvent[][] = [];
    const buffer = new EventBuffer((events) => applied.push(events));
    for (let sequence = 1; sequence <= 1_000; sequence += 1) buffer.push([telemetry(sequence % 2, sequence)]);
    buffer.push([offline(1, 5)]);
    expect(applied).toHaveLength(0);
    vi.advanceTimersByTime(FLUSH_MS);
    expect(applied).toHaveLength(1);
    expect(applied[0]!.map((event) => event.sequence).sort((a, b) => a - b)).toEqual([5, 999, 1_000]);
  });

  class FakeStream {
    readonly url: string;
    closed = false;
    #listeners = new Map<string, (event: never) => void>();
    constructor(url: string) {
      this.url = url;
    }
    addEventListener(type: string, listener: unknown) {
      this.#listeners.set(type, listener as (event: never) => void);
    }
    close() {
      this.closed = true;
    }
    emit(type: string, message?: StreamMessage, lastEventId = '') {
      this.#listeners.get(type)?.({ data: JSON.stringify(message), lastEventId } as never);
    }
  }

  const setup = async () => {
    const streams: FakeStream[] = [];
    const states: string[] = [];
    const events: PulseEvent[] = [];
    const fetchSnapshot = vi.fn(async () => snapshot());
    const onSignedOut = vi.fn();
    const client = new LiveClient({
      fetchSnapshot, onSnapshot: () => {}, onEvents: (batch) => events.push(...batch), onSignedOut, random: () => 1,
      onConnection: (state) => states.push(state),
      openStream: (url) => { const stream = new FakeStream(url); streams.push(stream); return stream as never; },
    });
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    streams[0]!.emit('message', { kind: 'status', status: 'live' });
    return { client, streams, states, events, fetchSnapshot, onSignedOut };
  };

  it('streams from the snapshot cursor, then reconnects from the last event without a new snapshot', async () => {
    const { client, streams, states, events, fetchSnapshot } = await setup();
    expect(streams[0]!.url).toBe('/api/stream?cursor=1-0');
    streams[0]!.emit('message', { kind: 'events', events: [telemetry(1, 12)] }, '7-3');
    streams[0]!.emit('error');
    expect(states.at(-1)).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(1_100);
    expect(streams[1]!.url).toBe('/api/stream?cursor=7-3');
    expect(streams[0]!.closed).toBe(true);
    expect([events.length, fetchSnapshot.mock.calls.length]).toEqual([1, 1]);
    client.stop();
  });

  it('polls while live delivery is degraded, then starts again from a fresh snapshot', async () => {
    const { client, streams, states, fetchSnapshot } = await setup();
    streams[0]!.emit('message', { kind: 'status', status: 'degraded' });
    expect(states.at(-1)).toBe('polling');
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(fetchSnapshot).toHaveBeenCalledTimes(4);
    streams[0]!.emit('message', { kind: 'status', status: 'live' });
    await vi.advanceTimersByTimeAsync(0);
    expect(streams).toHaveLength(2);
    streams[1]!.emit('message', { kind: 'status', status: 'live' });
    expect(states.at(-1)).toBe('live');
    const calls = fetchSnapshot.mock.calls.length;
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(fetchSnapshot).toHaveBeenCalledTimes(calls);
    client.stop();
  });

  it('polls if it cannot reconnect, and stops polling once it does', async () => {
    const { client, streams, states, fetchSnapshot } = await setup();
    for (let i = 0; i < 4; i += 1) {
      streams.at(-1)!.emit('error');
      await vi.advanceTimersByTimeAsync(10_000);
    }
    expect(states).toContain('polling');
    expect(fetchSnapshot.mock.calls.length).toBeGreaterThan(1);
    streams.at(-1)!.emit('message', { kind: 'status', status: 'live' });
    const calls = fetchSnapshot.mock.calls.length;
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(fetchSnapshot).toHaveBeenCalledTimes(calls);
    client.stop();
  });

  it('loads a snapshot on resync, reconnects after silence and signs out on 401', async () => {
    const { client, streams, fetchSnapshot, onSignedOut } = await setup();
    streams[0]!.emit('message', { kind: 'resync', reason: 'cursor_expired' });
    await vi.advanceTimersByTimeAsync(0);
    expect([fetchSnapshot.mock.calls.length, streams.length]).toEqual([2, 2]);
    await vi.advanceTimersByTimeAsync(SILENCE_MS + 1_100);
    expect(streams).toHaveLength(3);
    fetchSnapshot.mockRejectedValueOnce(new RequestError(401, 'unauthenticated', 'Sign in first'));
    streams[2]!.emit('message', { kind: 'resync', reason: 'cursor_expired' });
    await vi.advanceTimersByTimeAsync(0);
    expect(onSignedOut).toHaveBeenCalledOnce();
    client.stop();
  });

  it('spreads reconnects out and caps the wait', () => {
    expect(reconnectDelay(1, () => 0.5)).toBe(500);
    expect(reconnectDelay(50, () => 1)).toBe(10_000);
  });
});
