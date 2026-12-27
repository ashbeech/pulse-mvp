// Concept: agent authentication. The token decides the organisation, never the request body.
// Lookups are cached for 30 seconds, so a revoked token stops working within that time.
import type { FastifyRequest } from 'fastify';
import { hashAgentToken } from '@pulse/platform';
import { AppError } from '../errors.ts';
import type { AgentIdentity } from '../repositories/agent.repo.ts';

const CACHE_MS = 30_000;
const MAX_CACHED = 1_000;

export type AgentLookup = (tokenHash: string) => Promise<AgentIdentity | null>;

export function createAgentAuth(findAgent: AgentLookup) {
  const cache = new Map<string, { agent: AgentIdentity; expiresAt: number }>();

  return async (request: FastifyRequest): Promise<AgentIdentity> => {
    const [scheme, token] = (request.headers.authorization ?? '').split(' ');
    if (scheme !== 'Bearer' || !token) throw new AppError('unauthenticated', 'Agent token required');
    const hash = hashAgentToken(token);
    const cached = cache.get(hash);
    if (cached && cached.expiresAt > Date.now()) return cached.agent;

    const agent = await findAgent(hash);
    if (!agent) {
      cache.delete(hash);
      throw new AppError('unauthenticated', 'Agent token not recognised');
    }
    if (cache.size >= MAX_CACHED) cache.clear();
    cache.set(hash, { agent, expiresAt: Date.now() + CACHE_MS });
    return agent;
  };
}
