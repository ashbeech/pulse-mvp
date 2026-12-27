// Concept: tenant-scoped reads. The only organisation id used here comes from the session.
// The fleet history query scans every machine, which makes it the expensive one to cache.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HistoryRangeSchema } from '@pulse/contracts';
import type { SessionGuard } from '../middleware/session.ts';
import type { FleetService } from '../services/fleet.service.ts';
import type { HistoryService } from '../services/history.service.ts';
import { parseRequest } from '../validate.ts';

export const RangeQuerySchema = z.strictObject({ range: HistoryRangeSchema.default('15m') });

export function registerFleetRoutes(app: FastifyInstance, sessions: SessionGuard, fleet: FleetService, history: HistoryService): void {
  app.get('/api/fleet/snapshot', async (request) => fleet.snapshot((await sessions.require(request)).organisationId));

  app.get('/api/fleet/history', async (request) => {
    const { organisationId } = await sessions.require(request);
    return history.forFleet(organisationId, parseRequest(RangeQuerySchema, request.query).range);
  });
}
