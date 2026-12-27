// Concept: composition root. Every dependency is created or passed in here, so tests can build
// the same application against a test database.
import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import type { DatabaseClient } from '@pulse/database';
import { MetricsRegistry, type Logger } from '@pulse/platform';
import { registerErrorHandler } from './errors.ts';
import { createAgentAuth } from './middleware/agent-auth.ts';
import { findOrganisationByTokenHash } from './repositories/agent.repo.ts';
import { registerHealthRoutes } from './routes/health.ts';
import { registerIngestRoutes } from './routes/ingest.ts';
import { createIngestService } from './services/ingest.service.ts';

export type AppOptions = {
  database: DatabaseClient;
  logger: Logger;
  internalToken: string;
  metrics?: MetricsRegistry;
};

export function buildApp({ database, logger, internalToken, metrics = new MetricsRegistry() }: AppOptions): FastifyInstance {
  const app = Fastify({ loggerInstance: logger as FastifyBaseLogger, logController: new LogController({ disableRequestLogging: true }), bodyLimit: 512 * 1024 });
  let shuttingDown = false;
  app.addHook('preClose', async () => void (shuttingDown = true));

  registerErrorHandler(app);
  registerHealthRoutes(app, { db: database.db, metrics, internalToken, isShuttingDown: () => shuttingDown });
  registerIngestRoutes(app, {
    authenticateAgent: createAgentAuth((hash) => findOrganisationByTokenHash(database.db, hash)),
    ingest: createIngestService(database.db, metrics),
  });
  return app;
}
