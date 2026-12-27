// Concept: session routes. Only the login response sets the cookie,
// and JavaScript in the page can never read it.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { LoginRequestSchema, SwitchOrganisationSchema, type CurrentUser } from '@pulse/contracts';
import type { SessionGuard } from '../middleware/session.ts';
import type { AuthService } from '../services/auth.service.ts';
import { parseRequest } from '../validate.ts';

export function registerAuthRoutes(app: FastifyInstance, sessions: SessionGuard, auth: AuthService): void {
  const startSession = async (reply: FastifyReply, user: CurrentUser) => {
    await sessions.start(reply, {
      userId: user.id, organisationId: user.organisation.id, role: user.role, isOperator: user.isOperator,
    });
    return user;
  };

  app.post('/api/auth/login', async (request, reply) => {
    return startSession(reply, await auth.login(parseRequest(LoginRequestSchema, request.body)));
  });

  // The id in the request is only a wish. The service checks the membership before a new cookie is issued.
  app.post('/api/auth/switch', async (request, reply) => {
    const { userId } = await sessions.require(request);
    const { organisationId } = parseRequest(SwitchOrganisationSchema, request.body);
    return startSession(reply, await auth.currentUser(userId, organisationId));
  });

  app.post('/api/auth/logout', async (_request, reply) => {
    sessions.end(reply);
    return { ok: true };
  });

  app.get('/api/auth/me', async (request) => {
    const { userId, organisationId } = await sessions.require(request);
    return auth.currentUser(userId, organisationId);
  });
}
