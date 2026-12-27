// Concept: a resource check, not only a login check. A valid machine id from another organisation
// gets the same 404 as one that does not exist.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parseRequest } from '../validate.ts';
import { RangeQuerySchema, type ReadRouteOptions } from './fleet.ts';

const ParamsSchema = z.object({ machineId: z.uuid() });

export function registerMachineRoutes(app: FastifyInstance, { sessions, admission, fleet, history }: ReadRouteOptions): void {
  app.get('/api/machines/:machineId', async (request) => {
    const { organisationId } = await sessions.require(request);
    return fleet.machine(organisationId, parseRequest(ParamsSchema, request.params).machineId);
  });

  app.get('/api/machines/:machineId/history', async (request, reply) => {
    const { organisationId } = await sessions.require(request);
    const { machineId } = parseRequest(ParamsSchema, request.params);
    const { range } = parseRequest(RangeQuerySchema, request.query);
    admission.nonEssential();
    return reply.type('application/json').send(await history.machineJson(organisationId, machineId, range));
  });
}
