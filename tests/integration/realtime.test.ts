// Concept: prove that a browser misses nothing across a disconnect, a lost Redis connection or a stale cursor.
// Events go through the real fanout, Pub/Sub, gateway and an HTTP stream.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FleetSnapshotSchema, type PulseEvent } from '@pulse/contracts';
import { createFanout } from '@pulse/worker';
import { MetricsRegistry } from '@pulse/platform';
import { LiveGateway, type LiveClient } from '@pulse/api/gateway';
import { openStream, startTestApp, type TestApp } from './test-app.ts';
import { acme, freshMachine, globex, globexMachine, sampleFor, silentLogger, telemetryEvent } from './helpers.ts';

let app: TestApp;
let acmeCookie: string;
let globexCookie: string;
let send: (...events: PulseEvent[]) => Promise<void>;

beforeAll(async () => {
  app = await startTestApp('realtime');
  [acmeCookie, globexCookie] = await Promise.all([app.login('viewer@acme.example'), app.login('viewer@globex.example')]);
  const publisher = await app.connect();
  const fanout = createFanout(publisher, app.keys);
  send = (...events) => fanout(events.map((event, i) => ({ id: `${i}-0`, event })));
});
afterAll(() => app.stop());

const reading = () => telemetryEvent(sampleFor(freshMachine()));
const offline = (machineId: string): PulseEvent => {
  const { payload: _telemetry, ...rest } = telemetryEvent(sampleFor(machineId));
  return { ...rest, type: 'machine.offline', payload: { lastSeenAt: rest.occurredAt } };
};
const ids = (events: PulseEvent[]) => events.map((event) => event.eventId);
/** Skips the one-second snapshot cache. A cached cursor is still correct, but it would replay earlier tests' events too. */
const cursorNow = async () => {
  await app.redis.del(app.keys.cache(acme.id, 'snapshot'));
  return FleetSnapshotSchema.parse(await (await app.get('/api/fleet/snapshot', acmeCookie)).json()).cursor!;
};

describe('live stream', () => {
  it('delivers events to their own organisation only', async () => {
    const [ours, theirs] = await Promise.all([openStream(app, acmeCookie), openStream(app, globexCookie)]);
    await expect.poll(() => [ours.kinds(), theirs.kinds()]).toEqual([['live'], ['live']]);
    const [acmeEvent, globexEvent] = [reading(), telemetryEvent(sampleFor(globexMachine), globex.id)];
    await send(acmeEvent, globexEvent);
    await expect.poll(() => [ids(ours.events()), ids(theirs.events())]).toEqual([[acmeEvent.eventId], [globexEvent.eventId]]);
    ours.close();
    theirs.close();
  });

  it('sends only the latest reading per machine but never drops an offline event', async () => {
    const stream = await openStream(app, acmeCookie);
    await expect.poll(() => stream.kinds()).toEqual(['live']);
    const machineId = freshMachine();
    const [first, second] = [telemetryEvent(sampleFor(machineId)), telemetryEvent(sampleFor(machineId))];
    const gone = offline(freshMachine());
    await send(first, gone, second);
    await expect.poll(() => ids(stream.events())).toEqual([gone.eventId, second.eventId]);
    stream.close();
  });
});

describe('replay', () => {
  it('fills the gap between a snapshot and the stream, exactly once', async () => {
    const cursor = await cursorNow();
    const missed = [reading(), offline(freshMachine()), reading()];
    await send(...missed);
    const stream = await openStream(app, acmeCookie, cursor);
    await expect.poll(() => stream.events().length).toBe(3);
    const live = reading();
    await send(live);
    await expect.poll(() => ids(stream.events())).toEqual(ids([...missed, live]));
    stream.close();
  });

  it('continues from the last event id after a disconnect', async () => {
    const first = await openStream(app, acmeCookie, await cursorNow());
    const seen = reading();
    await send(seen);
    await expect.poll(() => ids(first.events())).toEqual([seen.eventId]);
    const lastId = first.received.at(-1)!.id!;
    first.close();
    const missed = reading();
    await send(missed);
    const second = await openStream(app, acmeCookie, lastId);
    await expect.poll(() => ids(second.events())).toEqual([missed.eventId]);
    second.close();
  });

  it('loses nothing when events arrive while a client is still replaying', async () => {
    const cursor = await cursorNow();
    const events = Array.from({ length: 60 }, () => offline(globexMachine)).map((event) => ({ ...event, eventId: crypto.randomUUID() }));
    const sending = (async () => {
      for (const event of events) await send(event);
    })();
    const streams = await Promise.all(Array.from({ length: 10 }, () => openStream(app, acmeCookie, cursor)));
    await sending;
    for (const stream of streams) {
      await expect.poll(() => new Set(ids(stream.events())).size).toBe(60);
      expect(ids(stream.events())).toEqual(ids(events));
      stream.close();
    }
  });

  it('asks for a fresh snapshot when the cursor is too old or from lost data', async () => {
    await send(reading());
    for (const cursor of ['1000-0', '9999999999999-0']) {
      const stream = await openStream(app, acmeCookie, cursor);
      await expect.poll(() => stream.kinds()).toEqual(['live', 'resync']);
      stream.close();
    }
    expect((await app.get('/api/stream?cursor=junk', acmeCookie)).status).toBe(400);
  });
});

describe('losing Redis', () => {
  it('tells clients, then sends what the gateway itself missed', async () => {
    const stream = await openStream(app, acmeCookie, await cursorNow());
    const before = reading();
    await send(before);
    await expect.poll(() => ids(stream.events())).toEqual([before.eventId]);

    // Closes only the subscriber, then publishes while nobody is listening on Pub/Sub.
    app.subscriberRedis.disconnect(false);
    await expect.poll(() => stream.kinds()).toContain('degraded');
    const missed = offline(freshMachine());
    await send(missed);
    await app.subscriberRedis.connect();
    await expect.poll(() => stream.kinds().at(-1)).not.toBe('degraded');
    await expect.poll(() => ids(stream.events())).toEqual([before.eventId, missed.eventId]);
    expect(stream.kinds().filter((kind) => kind === 'live')).toHaveLength(2);
    stream.close();
  });
});

describe('gateway limits', () => {
  const setup = async () => {
    const [redis, subscriberRedis] = await Promise.all([app.connect(), app.connect()]);
    const gateway = new LiveGateway({ redis, subscriberRedis, keys: app.keys, logger: silentLogger, metrics: new MetricsRegistry() });
    const client = (change: Partial<LiveClient> = {}) => {
      const state = { text: '', closed: false };
      gateway.join({
        organisationId: acme.id, cursor: null, expiresAt: new Date(Date.now() + 60_000), bufferedBytes: () => 0,
        write: (text) => void (state.text += text), close: () => void (state.closed = true), ...change,
      });
      return state;
    };
    return { gateway, client };
  };

  it('disconnects a slow client with a resync message and keeps the others', async () => {
    const { gateway, client } = await setup();
    const slow = client({ bufferedBytes: () => 50_000_000 });
    const healthy = client();
    await expect.poll(() => [slow.text, healthy.text].every((text) => text.includes('live'))).toBe(true);
    await send(reading());
    await expect.poll(() => slow.closed).toBe(true);
    expect(slow.text).toContain('slow_client');
    expect(healthy.closed).toBe(false);
    expect(gateway.connectionCount).toBe(1);
    gateway.close();
    expect(healthy.closed).toBe(true);
  });

  it('closes a stream when its session expires', async () => {
    const { gateway, client } = await setup();
    const expiring = client({ expiresAt: new Date(Date.now() + 100) });
    await expect.poll(() => expiring.closed).toBe(true);
    gateway.close();
  });
});

it('ends open streams on shutdown, so a replica can stop quickly', async () => {
  const other = await startTestApp('shutdown');
  const stream = await openStream(other, await other.login('viewer@acme.example'));
  await expect.poll(() => stream.kinds()).toEqual(['live']);
  const startedAt = Date.now();
  await other.stop();
  expect(Date.now() - startedAt).toBeLessThan(2_000);
  await expect.poll(() => stream.hasEnded()).toBe(true);
});
