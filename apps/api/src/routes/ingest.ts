// Concept: a thin route. It authenticates the agent, validates the batch and calls the service.
// It holds no business logic and no SQL.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { IngestBatchSchema } from '@pulse/contracts';
import type { IngestService } from '../services/ingest.service.ts';
import { parseRequest } from '../validate.ts';

export type IngestRouteOptions = {
  authenticateAgent: (request: FastifyRequest) => Promise<string>;
  ingest: IngestService;
};

export function registerIngestRoutes(app: FastifyInstance, { authenticateAgent, ingest }: IngestRouteOptions): void {
  app.post('/api/ingest/telemetry', async (request) => {
    const organisationId = await authenticateAgent(request);
    const { samples } = parseRequest(IngestBatchSchema, request.body);
    return ingest.ingest(organisationId, samples);
  });
}
