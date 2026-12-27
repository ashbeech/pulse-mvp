// Concept: tenant-scoped reads. The only organisation id used here comes from the session.
// The fleet history query scans every machine, which makes it the expensive one to cache.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HistoryRangeSchema } from '@pulse/contracts';
import type { Admission } from '../middleware/admission.ts';
import type { SessionGuard } from '../middleware/session.ts';
import type { FleetService } from '../services/fleet.service.ts';
import type { HistoryService } from '../services/history.service.ts';
import { parseRequest } from '../validate.ts';

export const RangeQuerySchema = z.strictObject({ range: HistoryRangeSchema.default('15m') });

export type ReadRouteOptions = { sessions: SessionGuard; admission: Admission; fleet: FleetService; history: HistoryService };

export function registerFleetRoutes(app: FastifyInstance, { sessions, admission, fleet, history }: ReadRouteOptions): void {
  // Never shed: this is the page's first load and its fallback.
  app.get('/api/fleet/snapshot', async (request, reply) => {
    const { organisationId } = await sessions.require(request);
    return reply.type('application/json').send(await fleet.snapshotJson(organisationId));
  });

  app.get('/api/fleet/history', async (request, reply) => {
    const { organisationId } = await sessions.require(request);
    const { range } = parseRequest(RangeQuerySchema, request.query);
    admission.nonEssential();
    return reply.type('application/json').send(await history.fleetJson(organisationId, range));
  });
}
