// Concept: composition root. Every dependency is created or passed in here, so tests can build
// the same application against a test database and a private Redis prefix.
import cookie from '@fastify/cookie';
import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import type { FeatureFlags } from '@pulse/contracts';
import type { DatabaseClient } from '@pulse/database';
import { createSessionCodec, MetricsRegistry, redisKeys, type Logger, type Redis, type RedisKeys } from '@pulse/platform';
import { JsonCache } from './cache/cache-aside.ts';
import { registerErrorHandler } from './errors.ts';
import { createAgentAuth } from './middleware/agent-auth.ts';
import { createAdmission, EventLoopMonitor } from './middleware/admission.ts';
import { createSessionGuard } from './middleware/session.ts';
import { LiveGateway } from './realtime/gateway.ts';
import { findAgentByTokenHash } from './repositories/agent.repo.ts';
import { registerAgentRoutes } from './routes/agents.ts';
import { registerAlertRoutes } from './routes/alerts.ts';
import { registerAuthRoutes } from './routes/auth.ts';
import { registerFleetRoutes } from './routes/fleet.ts';
import { registerIngestRoutes } from './routes/ingest.ts';
import { registerInternalRoutes } from './routes/internal.ts';
import { registerMachineRoutes } from './routes/machines.ts';
import { registerStreamRoute } from './routes/stream.ts';
import { createAuthService } from './services/auth.service.ts';
import { createFleetService } from './services/fleet.service.ts';
import { createHistoryService } from './services/history.service.ts';
import { createIngestService } from './services/ingest.service.ts';

export type AppOptions = {
  database: DatabaseClient;
  /** A separate pool for history queries. */
  reporting: DatabaseClient;
  redis: Redis;
  /** A second connection, because one in subscriber mode is used for nothing else. */
  subscriberRedis: Redis;
  keys?: RedisKeys;
  logger: Logger;
  sessionSecret: string;
  secureCookie: boolean;
  internalToken: string;
  metrics?: MetricsRegistry;
  /** Lower in tests, to reach the limit quickly. */
  samplesPerSecond?: number;
};

export function buildApp(options: AppOptions): FastifyInstance {
  const { database, reporting, redis, subscriberRedis, logger, keys = redisKeys(), metrics = new MetricsRegistry() } = options;
  const { db } = database;
  const app = Fastify({
    loggerInstance: logger as FastifyBaseLogger,
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 512 * 1024,
  });
  app.register(cookie);

  const sessions = createSessionGuard(createSessionCodec(options.sessionSecret), options.secureCookie);
  const gateway = new LiveGateway({ redis, subscriberRedis, keys, logger, metrics });
  // Each replica has its own flags. The Lab changes them on every replica before a comparison run.
  const flags: FeatureFlags = { cache: true, coalescing: true, admission: true };
  const cache = new JsonCache({ redis, keys, metrics, flags });
  const eventLoop = new EventLoopMonitor();
  const admission = createAdmission({
    flags, metrics, lagMs: () => eventLoop.lagMs, queriesWaiting: () => reporting.pool.waitingCount,
    ...(options.samplesPerSecond ? { samplesPerSecond: options.samplesPerSecond } : {}),
  });
  const fleet = createFleetService(db, redis, keys, cache);
  const history = createHistoryService(reporting.db, fleet, cache, admission);
  metrics.gauge('eventLoop.lagMs', () => eventLoop.lagMs);
  metrics.gauge('db.busy', () => [database, reporting].reduce((sum, { pool }) => sum + pool.totalCount - pool.idleCount + pool.waitingCount, 0));
  metrics.gauge('process.rssMb', () => Math.round(process.memoryUsage.rss() / 1_048_576));
  app.addHook('onResponse', async (request, reply) => {
    if (!request.url.startsWith('/api/') || request.url.startsWith('/api/stream')) return;
    const kind = request.url.startsWith('/api/ingest') ? 'ingest' : 'read';
    metrics.increment(`http.${kind}.requests`);
    if (reply.statusCode >= 500 && reply.statusCode !== 503) metrics.increment(`http.${kind}.errors`);
    metrics.observe(`http.${kind}`, reply.elapsedTime);
  });

  let shuttingDown = false;
  app.addHook('preClose', async () => {
    shuttingDown = true;
    // Open streams would keep the server alive. Closing them sends each browser to another replica.
    gateway.close();
    eventLoop.stop();
  });

  registerErrorHandler(app);
  registerInternalRoutes(app, { db, metrics, flags, internalToken: options.internalToken, isShuttingDown: () => shuttingDown });
  const authenticateAgent = createAgentAuth((hash) => findAgentByTokenHash(db, hash));
  registerAgentRoutes(app, authenticateAgent, db);
  registerIngestRoutes(app, {
    authenticateAgent,
    ingest: createIngestService(db, metrics),
    admission,
  });
  registerAuthRoutes(app, sessions, createAuthService(db));
  registerFleetRoutes(app, { sessions, admission, fleet, history });
  registerMachineRoutes(app, { sessions, admission, fleet, history });
  registerAlertRoutes(app, sessions, admission, db);
  registerStreamRoute(app, sessions, gateway);
  return app;
}
