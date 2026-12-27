// Concept: competing consumer groups. The alerts group and the fanout group each receive every event,
// and each keeps its own position, so a slow one does not hold back the other.
import { sql } from 'drizzle-orm';
import { createDatabase, rollUpSamples } from '@pulse/database';
import {
  createLogger, createRedis, DatabaseEnvSchema, InternalEnvSchema, loadConfig, MetricsRegistry, onShutdown,
  RedisEnvSchema, redisKeys, runLoop, startInternalServer, startTracing, TUNING, whenReady,
} from '@pulse/platform';
import { createAlertConsumer } from './consumers/alerts.ts';
import { Consumer } from './consumers/consumer.ts';
import { createFanout } from './consumers/fanout.ts';
import { sweepOffline } from './sweeps/offline.ts';
import { sweepRetention } from './sweeps/retention.ts';

const logger = createLogger('worker');
const stopTracing = startTracing('worker');
const config = loadConfig(DatabaseEnvSchema.extend(RedisEnvSchema.shape).extend(InternalEnvSchema.shape));
const database = createDatabase({
  url: config.DATABASE_URL,
  max: 5,
  onError: (error) => logger.warn({ err: error.message }, 'idle database connection failed'),
});
const { db } = database;
const keys = redisKeys();
const metrics = new MetricsRegistry();
const commands = createRedis({ url: config.REDIS_URL, logger });
const blocking = () => createRedis({ url: config.REDIS_URL, logger, blockingMs: TUNING.streams.blockMs });
const alertReader = blocking();
const fanoutReader = blocking();
const shared = { name: 'worker-1', keys, logger, metrics };

const alertConsumer = new Consumer({
  ...shared, ...createAlertConsumer(db, metrics), group: 'alerts', redis: alertReader, probe: () => db.execute(sql`select 1`),
});
const fanoutConsumer = new Consumer({
  ...shared, handle: createFanout(commands, keys), group: 'fanout', redis: fanoutReader, probe: () => commands.ping(),
});

const stop = new AbortController();
const loops = [
  runLoop('alerts', stop.signal, logger, async () => {
    await whenReady(alertReader);
    await alertConsumer.poll();
    return 0;
  }),
  runLoop('fanout', stop.signal, logger, async () => {
    await Promise.all([whenReady(fanoutReader), whenReady(commands)]);
    await fanoutConsumer.poll();
    return 0;
  }),
  runLoop('offline sweep', stop.signal, logger, async () => {
    metrics.increment('sweep.offline', await sweepOffline(db));
    return TUNING.offline.sweepEveryMs;
  }),
  runLoop('retention sweep', stop.signal, logger, async () => {
    const { dropped, deleted } = await sweepRetention(db);
    if (dropped.length > 0) logger.info({ dropped }, 'expired partitions dropped');
    metrics.increment('sweep.deleted', deleted);
    return TUNING.retention.sweepEveryMs;
  }),
  runLoop('rollup', stop.signal, logger, async () => {
    metrics.increment('rollup.rows', await rollUpSamples(db));
    return TUNING.rollup.everyMs;
  }),
];
const server = startInternalServer(config.INTERNAL_PORT, config.INTERNAL_TOKEN, {
  'GET /internal/metrics': () => metrics.snapshot(),
});
onShutdown(logger, async () => {
  stop.abort();
  for (const connection of [alertReader, fanoutReader, commands]) connection.disconnect();
  server.close();
  await Promise.race([Promise.all(loops), new Promise((resolve) => setTimeout(resolve, 2_000))]);
  await Promise.all([database.close(), stopTracing()]);
});
logger.info('worker started');
