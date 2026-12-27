// Concept: liveness and readiness differ. A process can be alive but not ready for traffic,
// for example while shutting down. Redis is not required, because the API still works without it.
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import type { Database } from '@pulse/database';
import { INTERNAL_TOKEN_HEADER, isInternalToken, type MetricsRegistry } from '@pulse/platform';
import { AppError } from '../errors.ts';

export type HealthRouteOptions = {
  db: Database;
  metrics: MetricsRegistry;
  internalToken: string;
  isShuttingDown: () => boolean;
};

export function registerHealthRoutes(app: FastifyInstance, options: HealthRouteOptions): void {
  app.get('/internal/health', async () => ({ status: 'ok' }));

  app.get('/internal/ready', async (_request, reply) => {
    if (options.isShuttingDown()) return reply.code(503).send({ status: 'shutting down' });
    await options.db.execute(sql`select 1`);
    return { status: 'ready' };
  });

  app.get('/internal/metrics', async (request) => {
    if (!isInternalToken(request.headers[INTERNAL_TOKEN_HEADER], options.internalToken)) {
      throw new AppError('unauthenticated', 'Internal token required');
    }
    return options.metrics.snapshot();
  });
}
