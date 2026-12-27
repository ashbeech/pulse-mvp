// Concept: Server-Sent Events. One long HTTP response carries every live update for the page.
// The browser reports its last event id when it reconnects, and the gateway replays from there.
import type { FastifyInstance } from 'fastify';
import { StreamCursorSchema } from '@pulse/contracts';
import type { SessionGuard } from '../middleware/session.ts';
import type { LiveGateway } from '../realtime/gateway.ts';
import { parseRequest } from '../validate.ts';

export function registerStreamRoute(app: FastifyInstance, sessions: SessionGuard, gateway: LiveGateway): void {
  app.get<{ Querystring: { cursor?: string } }>('/api/stream', async (request, reply) => {
    const session = await sessions.require(request);
    // The header is set only on the browser's own retry. The query is used when our code opens the connection.
    const supplied = request.headers['last-event-id'] ?? request.query.cursor;
    const cursor = supplied ? parseRequest(StreamCursorSchema, supplied) : null;

    reply.hijack();
    const response = reply.raw;
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      // Tells Nginx to pass each event on at once.
      'x-accel-buffering': 'no',
    });
    const leave = gateway.join({
      organisationId: session.organisationId,
      cursor,
      expiresAt: session.expiresAt,
      write: (text) => void response.write(text),
      bufferedBytes: () => response.writableLength,
      close: () => void response.end(),
    });
    response.on('close', leave);
    response.on('error', leave);
  });
}
