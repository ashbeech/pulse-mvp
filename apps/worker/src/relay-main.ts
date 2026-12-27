// Concept: the relay runs as its own process. Stopping the worker then builds a backlog in the Redis stream,
// and stopping Redis builds one in the Postgres outbox.
import { createDatabase } from '@pulse/database';
import {
  createLogger, createRedis, DatabaseEnvSchema, InternalEnvSchema, loadConfig, MetricsRegistry, onShutdown,
  RedisEnvSchema, redisKeys, runLoop, startInternalServer, startTracing, TUNING, whenReady,
} from '@pulse/platform';
import { consumerLag } from './consumers/consumer.ts';
import { outboxStatus, relayOnce } from './outbox/relay.ts';

const logger = createLogger('relay');
const stopTracing = startTracing('relay');
const config = loadConfig(DatabaseEnvSchema.extend(RedisEnvSchema.shape).extend(InternalEnvSchema.shape));
const database = createDatabase({
  url: config.DATABASE_URL,
  max: 3,
  onError: (error) => logger.warn({ err: error.message }, 'idle database connection failed'),
});
const redis = createRedis({ url: config.REDIS_URL, logger });
const keys = redisKeys();
const metrics = new MetricsRegistry();

// The relay reports queue depths because it keeps running while the worker or Redis is stopped.
const server = startInternalServer(config.INTERNAL_PORT, config.INTERNAL_TOKEN, {
  'GET /internal/metrics': async () => ({
    ...metrics.snapshot(),
    outbox: await outboxStatus(database.db),
    consumerLag: redis.status === 'ready' ? await consumerLag(redis, keys) : null,
  }),
});

const stop = new AbortController();
const loop = runLoop('relay', stop.signal, logger, async () => {
  if (redis.status !== 'ready') await whenReady(redis);
  const published = await relayOnce(database.db, redis, keys);
  metrics.increment('relay.published', published);
  return published === 0 ? TUNING.outbox.idleMs : 0;
});
onShutdown(logger, async () => {
  stop.abort();
  redis.disconnect();
  server.close();
  await Promise.race([loop, new Promise((resolve) => setTimeout(resolve, 2_000))]);
  await Promise.all([database.close(), stopTracing()]);
});
logger.info('relay started');
