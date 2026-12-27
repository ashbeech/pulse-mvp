// Concept: per-machine credentials. A shared enrolment token can only register a machine. In return the machine gets
// its own token, so one stolen laptop can be cut off without touching the rest of the fleet.
import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { EnrolRequestSchema, type EnrolResponse } from '@pulse/contracts';
import type { Database } from '@pulse/database';
import { hashAgentToken } from '@pulse/platform';
import { AppError } from '../errors.ts';
import { replaceMachineToken, upsertMachine, type AgentIdentity } from '../repositories/agent.repo.ts';
import { parseRequest } from '../validate.ts';

export function registerAgentRoutes(app: FastifyInstance, authenticateAgent: (request: FastifyRequest) => Promise<AgentIdentity>, db: Database): void {
  app.post('/api/agents/enrol', async (request): Promise<EnrolResponse> => {
    const agent = await authenticateAgent(request);
    if (agent.kind !== 'enrolment') throw new AppError('forbidden', 'This token cannot enrol machines');
    const details = parseRequest(EnrolRequestSchema, request.body);
    const token = randomBytes(32).toString('base64url');
    const machineId = await db.transaction(async (tx) => {
      const id = await upsertMachine(tx, agent.organisationId, randomUUID(), details);
      await replaceMachineToken(tx, { id: randomUUID(), organisationId: agent.organisationId, machineId: id, tokenHash: hashAgentToken(token) });
      return id;
    });
    return { machineId, token };
  });
}
