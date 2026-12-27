// Concept: the tenant comes from the session, never from the request. Handlers receive a Session
// and pass its organisation id to the services, so there is no tenant parameter to tamper with.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { SESSION_COOKIE, SESSION_LIFETIME_SECONDS, type Session, type SessionCodec, type SessionIdentity } from '@pulse/platform';
import { AppError } from '../errors.ts';

export function createSessionGuard(codec: SessionCodec, secureCookie: boolean) {
  const cookieOptions = { path: '/', httpOnly: true, sameSite: 'strict', secure: secureCookie } as const;
  return {
    async require(request: FastifyRequest): Promise<Session> {
      const session = await codec.open(request.cookies[SESSION_COOKIE]);
      if (!session) throw new AppError('unauthenticated', 'Sign in first');
      return session;
    },
    async start(reply: FastifyReply, identity: SessionIdentity): Promise<void> {
      reply.setCookie(SESSION_COOKIE, await codec.seal(identity), { ...cookieOptions, maxAge: SESSION_LIFETIME_SECONDS });
    },
    end(reply: FastifyReply): void {
      reply.clearCookie(SESSION_COOKIE, cookieOptions);
    },
  };
}
export type SessionGuard = ReturnType<typeof createSessionGuard>;
