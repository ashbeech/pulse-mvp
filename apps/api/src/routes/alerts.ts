// Concept: alert history over REST. New and resolved alerts arrive on the live stream,
// and this route serves the older pages.
import type { FastifyInstance } from 'fastify';
import { AlertQuerySchema, type AlertPage } from '@pulse/contracts';
import type { Database } from '@pulse/database';
import type { Admission } from '../middleware/admission.ts';
import type { SessionGuard } from '../middleware/session.ts';
import { listAlerts } from '../repositories/alert.repo.ts';
import { parseRequest } from '../validate.ts';

export function registerAlertRoutes(app: FastifyInstance, sessions: SessionGuard, admission: Admission, db: Database): void {
  app.get('/api/alerts', async (request): Promise<AlertPage> => {
    const { organisationId } = await sessions.require(request);
    const query = parseRequest(AlertQuerySchema, request.query);
    admission.nonEssential();
    const alerts = await listAlerts(db, organisationId, query);
    return { alerts, nextBefore: alerts.length === query.limit ? (alerts.at(-1)?.openedAt ?? null) : null };
  });
}
