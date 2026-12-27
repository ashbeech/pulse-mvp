// Concept: a resource check, not only a login check. A valid machine id from another organisation
// gets the same 404 as one that does not exist.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SessionGuard } from '../middleware/session.ts';
import type { FleetService } from '../services/fleet.service.ts';
import type { HistoryService } from '../services/history.service.ts';
import { parseRequest } from '../validate.ts';
import { RangeQuerySchema } from './fleet.ts';

const ParamsSchema = z.object({ machineId: z.uuid() });

export function registerMachineRoutes(app: FastifyInstance, sessions: SessionGuard, fleet: FleetService, history: HistoryService): void {
  app.get('/api/machines/:machineId', async (request) => {
    const { organisationId } = await sessions.require(request);
    return fleet.machine(organisationId, parseRequest(ParamsSchema, request.params).machineId);
  });

  app.get('/api/machines/:machineId/history', async (request) => {
    const { organisationId } = await sessions.require(request);
    const { machineId } = parseRequest(ParamsSchema, request.params);
    return history.forMachine(organisationId, machineId, parseRequest(RangeQuerySchema, request.query).range);
  });
}
