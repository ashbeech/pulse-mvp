// Concept: composition root. Every dependency is created or passed in here, so tests can build
// the same application against a test database and a private Redis prefix.
import cookie from '@fastify/cookie';
import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import type { DatabaseClient } from '@pulse/database';
import { createSessionCodec, MetricsRegistry, redisKeys, type Logger, type Redis, type RedisKeys } from '@pulse/platform';
import { registerErrorHandler } from './errors.ts';
import { createAgentAuth } from './middleware/agent-auth.ts';
import { createSessionGuard } from './middleware/session.ts';
import { LiveGateway } from './realtime/gateway.ts';
import { findOrganisationByTokenHash } from './repositories/agent.repo.ts';
import { registerAlertRoutes } from './routes/alerts.ts';
import { registerAuthRoutes } from './routes/auth.ts';
import { registerFleetRoutes } from './routes/fleet.ts';
import { registerHealthRoutes } from './routes/health.ts';
import { registerIngestRoutes } from './routes/ingest.ts';
import { registerMachineRoutes } from './routes/machines.ts';
import { registerStreamRoute } from './routes/stream.ts';
import { createAuthService } from './services/auth.service.ts';
import { createFleetService } from './services/fleet.service.ts';
import { createHistoryService } from './services/history.service.ts';
import { createIngestService } from './services/ingest.service.ts';

export type AppOptions = {
  database: DatabaseClient;
  redis: Redis;
  /** A second connection, because one in subscriber mode is used for nothing else. */
  subscriberRedis: Redis;
  keys?: RedisKeys;
  logger: Logger;
  sessionSecret: string;
  secureCookie: boolean;
  internalToken: string;
  metrics?: MetricsRegistry;
};

export function buildApp(options: AppOptions): FastifyInstance {
  const { database, redis, subscriberRedis, logger, keys = redisKeys(), metrics = new MetricsRegistry() } = options;
  const { db } = database;
  const app = Fastify({
    loggerInstance: logger as FastifyBaseLogger,
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 512 * 1024,
  });
  app.register(cookie);

  const sessions = createSessionGuard(createSessionCodec(options.sessionSecret), options.secureCookie);
  const gateway = new LiveGateway({ redis, subscriberRedis, keys, logger, metrics });
  const fleet = createFleetService(db, redis, keys);
  const history = createHistoryService(db, fleet);

  let shuttingDown = false;
  app.addHook('preClose', async () => {
    shuttingDown = true;
    // Open streams would keep the server alive. Closing them sends each browser to another replica.
    gateway.close();
  });

  registerErrorHandler(app);
  registerHealthRoutes(app, { db, metrics, internalToken: options.internalToken, isShuttingDown: () => shuttingDown });
  registerIngestRoutes(app, {
    authenticateAgent: createAgentAuth((hash) => findOrganisationByTokenHash(db, hash)),
    ingest: createIngestService(db, metrics),
  });
  registerAuthRoutes(app, sessions, createAuthService(db));
  registerFleetRoutes(app, sessions, fleet, history);
  registerMachineRoutes(app, sessions, fleet, history);
  registerAlertRoutes(app, sessions, db);
  registerStreamRoute(app, sessions, gateway);
  return app;
}
