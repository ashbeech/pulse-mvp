// Concept: the real-time gateway. Each organisation is a room. Events are collected for 250 ms, reduced to the
// latest reading per machine, serialised once and written to every browser in the room.
import type { StreamMessage } from '@pulse/contracts';
import { TUNING, whenReady, withBatchSpans, type Logger, type MetricsRegistry, type Redis, type RedisKeys } from '@pulse/platform';
import { coalesce, compareIds, readReplay, type LiveEntry } from './replay.ts';
import { Subscriber } from './subscriber.ts';

export type LiveClient = {
  organisationId: string;
  cursor: string | null;
  expiresAt: Date;
  write: (text: string) => void;
  bufferedBytes: () => number;
  close: () => void;
};

type Frame = { id: string; entries: LiveEntry[]; text: string };
type Member = LiveClient & {
  /** Frames that arrive while this client is still replaying. Null once it is live. */
  held: Frame[] | null;
  /** The newest entry already sent to this client by replay. */
  sentUpTo: string | null;
  timer: NodeJS.Timeout;
};
type Room = {
  organisationId: string;
  members: Set<Member>;
  pending: LiveEntry[];
  /** The newest stream id received. After an outage, reading resumes from here. */
  lastId: string | null;
  /** Live entries that arrive while the room is catching up. */
  held: LiveEntry[] | null;
  subscribed: Promise<void>;
};

export type GatewayOptions = {
  /** Used only for subscriptions, because the connection's lifetime decides when the live feed is down. */
  subscriberRedis: Redis;
  redis: Redis;
  keys: RedisKeys;
  logger: Logger;
  metrics: MetricsRegistry;
};

const message = (body: StreamMessage) => `data: ${JSON.stringify(body)}\n\n`;
const HEARTBEAT = 'event: ping\ndata: {}\n\n';

export class LiveGateway {
  readonly #options: GatewayOptions;
  readonly #rooms = new Map<string, Room>();
  readonly #subscriber: Subscriber;
  readonly #timers: NodeJS.Timeout[];
  #live = false;
  #closed = false;

  constructor(options: GatewayOptions) {
    this.#options = options;
    this.#subscriber = new Subscriber(options.subscriberRedis, options.logger, {
      onEntries: (channel, entries) => this.#receive(channel, entries),
      onDown: () => this.#goDown(),
      onUp: () => this.#comeBack(),
    });
    this.#timers = [
      setInterval(() => this.flush(), TUNING.live.flushMs),
      setInterval(() => this.#broadcast(HEARTBEAT), TUNING.live.heartbeatMs),
    ];
    options.metrics.gauge('sse.connections', () => this.connectionCount);
  }

  get connectionCount(): number {
    let count = 0;
    for (const room of this.#rooms.values()) count += room.members.size;
    return count;
  }

  /** Adds a browser to its organisation's room. Returns the function that removes it. */
  join(client: LiveClient): () => void {
    const room = this.#room(client.organisationId);
    const member: Member = {
      ...client,
      held: [],
      sentUpTo: client.cursor,
      timer: setTimeout(() => client.close(), Math.max(0, client.expiresAt.getTime() - Date.now())),
    };
    room.members.add(member);
    void this.#catchUpMember(room, member);
    if (this.#closed) client.close();

    return () => {
      clearTimeout(member.timer);
      room.members.delete(member);
      if (room.members.size === 0 && this.#rooms.get(room.organisationId) === room) {
        this.#rooms.delete(room.organisationId);
        this.#subscriber.unsubscribe(this.#channel(room)).catch(() => {});
      }
    };
  }

  /** Sends one frame per room. Its id is the newest entry it covers, so a cursor never skips an unsent event. */
  flush(): void {
    for (const room of this.#rooms.values()) {
      const last = room.pending.at(-1);
      if (!last) continue;
      const entries = room.pending;
      room.pending = [];
      const frame = this.#frame(entries, last.id);
      for (const member of room.members) {
        if (member.held) member.held.push(frame);
        else this.#send(room, member, frame);
      }
      void withBatchSpans('send to browsers', entries.map((entry) => entry.event.traceparent), { 'pulse.browsers': room.members.size }, async () => {});
    }
  }

  close(): void {
    this.#closed = true;
    this.#timers.forEach(clearInterval);
    this.flush();
    for (const room of this.#rooms.values()) for (const member of room.members) member.close();
  }

  #room(organisationId: string): Room {
    const existing = this.#rooms.get(organisationId);
    if (existing) return existing;
    const room: Room = { organisationId, members: new Set(), pending: [], lastId: null, held: null, subscribed: Promise.resolve() };
    this.#rooms.set(organisationId, room);
    room.subscribed = this.#subscriber.subscribe(this.#channel(room));
    room.subscribed.catch(() => {});
    return room;
  }

  /** Subscribe first, then replay, then send what arrived meanwhile. Any other order can lose an event. */
  async #catchUpMember(room: Room, member: Member): Promise<void> {
    const { redis, keys, metrics } = this.#options;
    try {
      await room.subscribed;
      if (!this.#live) throw new Error('live feed is down');
      member.write(message({ kind: 'status', status: 'live' }));
      if (member.cursor) {
        const replay = await readReplay(redis, keys.organisationStream(room.organisationId), member.cursor);
        if (replay.status === 'expired') {
          metrics.increment('sse.resyncs');
          member.write(message({ kind: 'resync', reason: 'cursor_expired' }));
        } else if (replay.entries.length > 0) {
          metrics.increment('sse.replayed', replay.entries.length);
          member.write(this.#frame(replay.entries, replay.lastId).text);
          member.sentUpTo = replay.lastId;
        }
      }
    } catch {
      member.write(message({ kind: 'status', status: 'degraded' }));
    }
    const held = member.held ?? [];
    member.held = null;
    for (const frame of held) this.#send(room, member, frame);
  }

  #receive(channel: string, entries: LiveEntry[]): void {
    for (const room of this.#rooms.values()) {
      if (this.#channel(room) !== channel) continue;
      if (room.held) room.held.push(...entries);
      else this.#accept(room, entries);
    }
  }

  /** Ignores entries already received, so catching up and live delivery can overlap safely. */
  #accept(room: Room, entries: LiveEntry[]): void {
    for (const entry of entries) {
      if (room.lastId && compareIds(entry.id, room.lastId) <= 0) continue;
      room.pending.push(entry);
      room.lastId = entry.id;
    }
  }

  #goDown(): void {
    if (!this.#live) return;
    this.#live = false;
    this.#options.logger.warn('live feed is down, clients fall back to polling');
    this.#broadcast(message({ kind: 'status', status: 'degraded' }));
  }

  async #comeBack(): Promise<void> {
    const { redis, keys, logger } = this.#options;
    // Both connections return at about the same time, in either order. Catching up needs this one.
    await whenReady(redis);
    for (const room of this.#rooms.values()) {
      if (!room.lastId) continue;
      room.held = [];
      try {
        const replay = await readReplay(redis, keys.organisationStream(room.organisationId), room.lastId);
        if (replay.status === 'ok') this.#accept(room, replay.entries);
        else for (const member of room.members) member.write(message({ kind: 'resync', reason: 'cursor_expired' }));
      } finally {
        const held = room.held;
        room.held = null;
        this.#accept(room, held);
      }
    }
    if (!this.#live) logger.info('live feed is up');
    this.#live = true;
    this.#broadcast(message({ kind: 'status', status: 'live' }));
  }

  #frame(entries: LiveEntry[], id: string): Frame {
    const events = coalesce(entries).map((entry) => entry.event);
    return { id, entries, text: `id: ${id}\n${message({ kind: 'events', events })}` };
  }

  #send(room: Room, member: Member, frame: Frame): void {
    if (member.bufferedBytes() > TUNING.live.maxBufferedBytes) {
      this.#options.metrics.increment('sse.slow_disconnects');
      member.write(message({ kind: 'resync', reason: 'slow_client' }));
      member.close();
      room.members.delete(member);
      return;
    }
    // The first live frames can overlap what replay already sent. After that everyone shares one string.
    const first = frame.entries[0];
    if (member.sentUpTo && first && compareIds(first.id, member.sentUpTo) <= 0) {
      const { sentUpTo } = member;
      const unseen = frame.entries.filter((entry) => compareIds(entry.id, sentUpTo) > 0);
      if (unseen.length === 0) return;
      frame = this.#frame(unseen, frame.id);
    } else {
      member.sentUpTo = null;
    }
    member.write(frame.text);
    this.#options.metrics.increment('sse.frames');
  }

  #broadcast(text: string): void {
    for (const room of this.#rooms.values()) for (const member of room.members) if (!member.held) member.write(text);
  }

  #channel(room: Room): string {
    return this.#options.keys.organisationChannel(room.organisationId);
  }
}
