// Concept: process entry point. It loads config, builds the app and handles shutdown.
// It holds no request logic, so tests never need this file.
import { createDatabase } from '@pulse/database';
import {
  createLogger, createRedis, MetricsRegistry, DatabaseEnvSchema, InternalEnvSchema, loadConfig, onShutdown, RedisEnvSchema, SessionEnvSchema,
} from '@pulse/platform';
import { buildApp } from './app.ts';

const logger = createLogger('api');
const config = loadConfig(
  DatabaseEnvSchema.extend(RedisEnvSchema.shape).extend(SessionEnvSchema.shape).extend(InternalEnvSchema.shape),
);
const metrics = new MetricsRegistry();
const database = createDatabase({
  url: config.DATABASE_URL,
  max: config.DATABASE_POOL_MAX,
  onError: (error) => logger.warn({ err: error.message }, 'idle database connection failed'),
  onQuery: () => metrics.increment('db.queries'),
});
const redis = createRedis({ url: config.REDIS_URL, logger });
const subscriberRedis = createRedis({ url: config.REDIS_URL, logger });
const app = buildApp({
  database, redis, subscriberRedis, logger, metrics,
  sessionSecret: config.SESSION_SECRET, secureCookie: config.COOKIE_SECURE, internalToken: config.INTERNAL_TOKEN,
});

onShutdown(logger, async () => {
  await app.close();
  redis.disconnect();
  subscriberRedis.disconnect();
  await database.close();
});
await app.listen({ host: '0.0.0.0', port: 3_000 });
