// Concept: Redis is allowed to fail. Commands fail within a second instead of queueing,
// so a caller can fall back to Postgres while Redis is down.
import { Redis } from 'ioredis';
import type { Logger } from 'pino';

export type { Redis } from 'ioredis';

export type RedisOptions = {
  url: string;
  logger: Logger;
  /** For a connection that runs blocking reads. Everything else shares the one-second limit. */
  blockingMs?: number;
};

export function createRedis({ url, logger, blockingMs }: RedisOptions): Redis {
  const redis = new Redis(url, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    connectTimeout: 2_000,
    retryStrategy: (attempt) => Math.min(100 * 2 ** Math.min(attempt, 5), 2_000),
    ...(blockingMs ? { blockingTimeout: blockingMs, blockingTimeoutGrace: 1_000 } : { commandTimeout: 1_000 }),
  });
  let reported = false;
  redis.on('error', (error: Error) => {
    if (!reported) logger.warn({ err: error.message }, 'redis unavailable, retrying');
    reported = true;
  });
  redis.on('ready', () => {
    if (reported) logger.info('redis connected again');
    reported = false;
  });
  return redis;
}

/** Resolves once the connection accepts commands. */
export function whenReady(redis: Redis): Promise<void> {
  if (redis.status === 'ready') return Promise.resolve();
  return new Promise((resolve) => redis.once('ready', () => resolve()));
}

/** Every key and channel name. The prefix keeps tests away from the demo's data, including Pub/Sub channels. */
export function redisKeys(prefix = 'pulse') {
  return {
    events: `${prefix}:events`,
    deadLetters: `${prefix}:events:dead`,
    organisationStream: (organisationId: string) => `${prefix}:org:${organisationId}:events`,
    organisationChannel: (organisationId: string) => `${prefix}:org:${organisationId}:live`,
    cache: (organisationId: string, name: string) => `${prefix}:cache:${organisationId}:${name}`,
  };
}
export type RedisKeys = ReturnType<typeof redisKeys>;
