// Concept: a consumer group reader. Redis remembers the last entry given to the group and every entry
// not yet acknowledged, so a restarted worker continues where it stopped and loses nothing.
import { PulseEventSchema, type PulseEvent } from '@pulse/contracts';
import { TUNING, withBatchSpans, type Logger, type MetricsRegistry, type Redis, type RedisKeys } from '@pulse/platform';

export type StreamEntry = { id: string; event: PulseEvent };
type RawEntry = [id: string, fields: string[] | null];

export type ConsumerOptions = {
  group: string;
  /** Stable across restarts, so the worker finds its own unacknowledged entries again. */
  name: string;
  /** Blocking reads hold a connection, so each consumer needs its own. */
  redis: Redis;
  keys: RedisKeys;
  logger: Logger;
  metrics: MetricsRegistry;
  /** Runs before the first read, with the time of the oldest entry still to be processed. */
  prepare?: (resumeFrom: Date) => Promise<void>;
  /** Must be safe to run twice with the same entries. */
  handle: (entries: StreamEntry[]) => Promise<void>;
  /** Tells a bad event apart from a dependency being down. Throws when the dependency is down. */
  probe: () => Promise<unknown>;
  blockMs?: number;
};

export class Consumer {
  readonly #options: ConsumerOptions;
  #ready = false;
  #readPending = true;
  #lastClaim = 0;

  constructor(options: ConsumerOptions) {
    this.#options = options;
  }

  /** Reads and processes one batch. Returns the number of entries read. Call it in a loop. */
  async poll(): Promise<number> {
    if (!this.#ready) await this.#start();
    try {
      await this.#claimAbandoned();
      let entries = await this.#read();
      if (entries.length === 0 && this.#readPending) {
        // Nothing left over from before the restart, so move on to new entries.
        this.#readPending = false;
        entries = await this.#read();
      }
      if (entries.length === 0) return 0;
      await this.#process(entries);
      return entries.length;
    } catch (error) {
      // Start again from the pending list, so entries that were read but not acknowledged are retried.
      // This also recreates the group if Redis came back empty.
      this.#ready = false;
      throw error;
    }
  }

  async #start(): Promise<void> {
    const { redis, keys, group, prepare } = this.#options;
    await redis.xgroup('CREATE', keys.events, group, '0', 'MKSTREAM').catch((error: Error) => {
      if (!error.message.includes('BUSYGROUP')) throw error;
    });
    if (prepare) await prepare(await this.#resumePoint());
    this.#readPending = true;
    this.#ready = true;
  }

  async #resumePoint(): Promise<Date> {
    const { redis, keys, group } = this.#options;
    const [, oldestPending] = (await redis.xpending(keys.events, group)) as [number, string | null];
    const groups = (await redis.xinfo('GROUPS', keys.events)) as unknown[][];
    const mine = groups.find((fields) => fields[1] === group) ?? [];
    const lastDelivered = String(mine[mine.indexOf('last-delivered-id') + 1] ?? '0-0');
    const time = Number((oldestPending ?? lastDelivered).split('-')[0]);
    if (time > 0) return new Date(time);
    // A new group reads from the start of the stream.
    const [first] = (await redis.xrange(keys.events, '-', '+', 'COUNT', 1)) as RawEntry[];
    return first ? new Date(Number(first[0].split('-')[0])) : new Date();
  }

  async #read(): Promise<RawEntry[]> {
    const { redis, keys, group, name, blockMs = TUNING.streams.blockMs } = this.#options;
    const count = TUNING.streams.readCount;
    const reply = (
      this.#readPending
        ? await redis.xreadgroup('GROUP', group, name, 'COUNT', count, 'STREAMS', keys.events, '0')
        : await redis.xreadgroup('GROUP', group, name, 'COUNT', count, 'BLOCK', blockMs, 'STREAMS', keys.events, '>')
    ) as [string, RawEntry[]][] | null;
    return reply?.[0]?.[1] ?? [];
  }

  /** Takes over entries left behind by a consumer that crashed and never came back under the same name. */
  async #claimAbandoned(): Promise<void> {
    if (Date.now() - this.#lastClaim < TUNING.streams.claimIdleMs) return;
    this.#lastClaim = Date.now();
    const { redis, keys, group, name } = this.#options;
    const [, claimed] = (await redis.xautoclaim(
      keys.events, group, name, TUNING.streams.claimIdleMs, '0-0', 'COUNT', TUNING.streams.readCount,
    )) as [string, RawEntry[]];
    if (claimed.length > 0) this.#readPending = true;
  }

  async #process(raw: RawEntry[]): Promise<void> {
    const { handle, probe, metrics, group } = this.#options;
    const valid: StreamEntry[] = [];
    for (const [id, fields] of raw) {
      const event = parseEvent(fields);
      if (event) valid.push({ id, event });
      else await this.#deadLetter(id, fields, 'invalid event');
    }
    try {
      await withBatchSpans(`consume: ${group}`, valid.map((entry) => entry.event.traceparent), { 'pulse.events': valid.length }, () => handle(valid));
      await this.#acknowledge(valid.map((entry) => entry.id));
    } catch {
      // Either the database is down, and everything must wait, or one event is bad and must not block the rest.
      await probe();
      for (const entry of valid) await this.#processAlone(entry);
    }
    metrics.increment(`consumer.${group}.processed`, valid.length);
  }

  async #processAlone(entry: StreamEntry): Promise<void> {
    const { handle, probe } = this.#options;
    for (let attempt = 1; ; attempt += 1) {
      try {
        await handle([entry]);
        return await this.#acknowledge([entry.id]);
      } catch (error) {
        await probe();
        if (attempt >= TUNING.streams.maxAttempts) {
          return this.#deadLetter(entry.id, ['event', JSON.stringify(entry.event)], String(error));
        }
      }
    }
  }

  async #acknowledge(ids: string[]): Promise<void> {
    const { redis, keys, group } = this.#options;
    if (ids.length > 0) await redis.xack(keys.events, group, ...ids);
  }

  async #deadLetter(id: string, fields: string[] | null, reason: string): Promise<void> {
    const { redis, keys, group, logger, metrics } = this.#options;
    // A trimmed entry comes back without fields. There is nothing left to keep.
    if (fields) {
      await redis.xadd(keys.deadLetters, 'MAXLEN', '~', 10_000, '*', 'group', group, 'entry', id, 'reason', reason, ...fields);
      logger.error({ group, id, reason }, 'event moved to the dead-letter stream');
      metrics.increment(`consumer.${group}.dead_lettered`);
    }
    await this.#acknowledge([id]);
  }
}

function parseEvent(fields: string[] | null): PulseEvent | null {
  const text = fields?.[fields.indexOf('event') + 1];
  if (!text) return null;
  try {
    return PulseEventSchema.parse(JSON.parse(text));
  } catch {
    return null;
  }
}

/** Entries the group has not read yet, plus entries read but not acknowledged. */
export async function consumerLag(redis: Redis, keys: RedisKeys): Promise<Record<string, number>> {
  const groups = (await redis.xinfo('GROUPS', keys.events).catch(() => [])) as unknown[][];
  return Object.fromEntries(
    groups.map((fields) => {
      const value = (name: string) => fields[fields.indexOf(name) + 1];
      return [String(value('name')), Number(value('lag') ?? 0) + Number(value('pending') ?? 0)];
    }),
  );
}
