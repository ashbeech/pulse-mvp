// Concept: Pub/Sub reaches every replica but keeps nothing. After a dropped Redis connection the subscriber
// subscribes again first, then asks the gateway to read what it missed from the stream.
import type { Logger, Redis } from '@pulse/platform';
import type { LiveEntry } from './replay.ts';

export type SubscriberHandlers = {
  onEntries: (channel: string, entries: LiveEntry[]) => void;
  onDown: () => void;
  /** Runs after every channel is subscribed again. */
  onUp: () => Promise<void>;
};

export class Subscriber {
  readonly #redis: Redis;
  readonly #channels = new Set<string>();

  constructor(redis: Redis, logger: Logger, handlers: SubscriberHandlers) {
    this.#redis = redis;
    redis.on('message', (channel: string, text: string) => handlers.onEntries(channel, JSON.parse(text) as LiveEntry[]));
    redis.on('close', handlers.onDown);
    const restore = async () => {
      if (this.#channels.size > 0) await redis.subscribe(...this.#channels);
      await handlers.onUp();
    };
    const onReady = () => {
      restore().catch((error: Error) => {
        logger.warn({ err: error.message }, 'could not restore live subscriptions');
        // Reconnecting runs the whole sequence again.
        redis.disconnect(true);
      });
    };
    redis.on('ready', onReady);
    if (redis.status === 'ready') onReady();
  }

  async subscribe(channel: string): Promise<void> {
    this.#channels.add(channel);
    if (this.#redis.status === 'ready') await this.#redis.subscribe(channel);
  }

  async unsubscribe(channel: string): Promise<void> {
    this.#channels.delete(channel);
    if (this.#redis.status === 'ready') await this.#redis.unsubscribe(channel);
  }
}
