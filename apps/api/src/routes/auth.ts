// Concept: session routes. Only the login response sets the cookie,
// and JavaScript in the page can never read it.
import type { FastifyInstance } from 'fastify';
import { LoginRequestSchema } from '@pulse/contracts';
import type { SessionGuard } from '../middleware/session.ts';
import type { AuthService } from '../services/auth.service.ts';
import { parseRequest } from '../validate.ts';

export function registerAuthRoutes(app: FastifyInstance, sessions: SessionGuard, auth: AuthService): void {
  app.post('/api/auth/login', async (request, reply) => {
    const user = await auth.login(parseRequest(LoginRequestSchema, request.body));
    await sessions.start(reply, {
      userId: user.id, organisationId: user.organisation.id, role: user.role, isOperator: user.isOperator,
    });
    return user;
  });

  app.post('/api/auth/logout', async (_request, reply) => {
    sessions.end(reply);
    return { ok: true };
  });

  app.get('/api/auth/me', async (request) => auth.currentUser((await sessions.require(request)).userId));
}
