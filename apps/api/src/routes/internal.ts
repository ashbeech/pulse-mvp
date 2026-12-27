// Concept: liveness, readiness and measurement. Nginx never forwards /internal, and everything except the two
// health checks also needs the internal token. Redis is not needed for readiness, because reads work without it.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sql } from 'drizzle-orm';
import { FeatureFlagsSchema, type FeatureFlags } from '@pulse/contracts';
import type { Database } from '@pulse/database';
import { INTERNAL_TOKEN_HEADER, isInternalToken, type MetricsRegistry } from '@pulse/platform';
import { AppError } from '../errors.ts';
import { parseRequest } from '../validate.ts';

export type InternalRouteOptions = {
  db: Database;
  metrics: MetricsRegistry;
  flags: FeatureFlags;
  internalToken: string;
  isShuttingDown: () => boolean;
};

export function registerInternalRoutes(app: FastifyInstance, options: InternalRouteOptions): void {
  const requireToken = async (request: FastifyRequest) => {
    if (!isInternalToken(request.headers[INTERNAL_TOKEN_HEADER], options.internalToken)) {
      throw new AppError('unauthenticated', 'Internal token required');
    }
  };

  app.get('/internal/health', async () => ({ status: 'ok' }));
  app.get('/internal/ready', async (_request, reply) => {
    if (options.isShuttingDown()) return reply.code(503).send({ status: 'shutting down' });
    await options.db.execute(sql`select 1`);
    return { status: 'ready' };
  });
  app.get('/internal/metrics', { onRequest: requireToken }, async () => ({ ...options.metrics.snapshot(), flags: options.flags }));
  app.put('/internal/flags', { onRequest: requireToken }, async (request) =>
    Object.assign(options.flags, parseRequest(FeatureFlagsSchema, request.body)),
  );
}
