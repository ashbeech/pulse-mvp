// Concept: internal endpoints for processes that have no public API.
// The relay, worker and simulator use this for health checks, metrics and Lab control.
import { timingSafeEqual } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { hashAgentToken } from './credentials.ts';

export const INTERNAL_TOKEN_HEADER = 'x-internal-token';
const MAX_BODY_BYTES = 64 * 1024;

export type InternalRoute = (body: unknown) => unknown;

/** Compares hashes so that neither the content nor the length of the token leaks through timing. */
export function isInternalToken(supplied: string | string[] | undefined, expected: string): boolean {
  if (typeof supplied !== 'string') return false;
  return timingSafeEqual(Buffer.from(hashAgentToken(supplied)), Buffer.from(hashAgentToken(expected)));
}

/** Routes are keyed as "GET /internal/metrics". `/internal/health` is open so Docker can call it. */
export function startInternalServer(port: number, token: string, routes: Record<string, InternalRoute>): Server {
  const server = createServer(async (request, response) => {
    const reply = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (request.url === '/internal/health') return reply(200, { status: 'ok' });
    if (!isInternalToken(request.headers[INTERNAL_TOKEN_HEADER], token)) return reply(401, { error: 'unauthenticated' });
    const route = routes[`${request.method} ${request.url}`];
    if (!route) return reply(404, { error: 'not_found' });
    try {
      let text = '';
      for await (const chunk of request) {
        text += String(chunk);
        if (text.length > MAX_BODY_BYTES) return reply(413, { error: 'invalid_request' });
      }
      reply(200, (await route(text ? JSON.parse(text) : undefined)) ?? { ok: true });
    } catch {
      reply(400, { error: 'invalid_request' });
    }
  });
  return server.listen(port);
}
