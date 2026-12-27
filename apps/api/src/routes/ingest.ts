// Concept: a thin route. It authenticates the agent, validates the batch and calls the service.
// It holds no business logic and no SQL.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { IngestBatchSchema } from '@pulse/contracts';
import type { AgentIdentity } from '../repositories/agent.repo.ts';
import type { Admission } from '../middleware/admission.ts';
import type { IngestService } from '../services/ingest.service.ts';
import { parseRequest } from '../validate.ts';

export type IngestRouteOptions = {
  authenticateAgent: (request: FastifyRequest) => Promise<AgentIdentity>;
  ingest: IngestService;
  admission: Admission;
};

export function registerIngestRoutes(app: FastifyInstance, { authenticateAgent, ingest, admission }: IngestRouteOptions): void {
  app.post('/api/ingest/telemetry', async (request) => {
    const agent = await authenticateAgent(request);
    // Counted before validation, because validating a flood is itself expensive.
    const claimed = (request.body as { samples?: unknown } | null)?.samples;
    admission.ingest(Array.isArray(claimed) ? claimed.length : 1);
    const { samples } = parseRequest(IngestBatchSchema, request.body);
    return ingest.ingest(agent, samples);
  });
}
