// Concept: one error shape. Services throw an AppError, and the error handler turns it into
// the shared ApiError contract. Unexpected errors never leak details to the client.
import type { FastifyInstance } from 'fastify';
import type { ApiError } from '@pulse/contracts';

const STATUS: Record<ApiError['error'], number> = {
  invalid_request: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  internal: 500,
  overloaded: 503,
};

export class AppError extends Error {
  readonly code: ApiError['error'];
  readonly retryAfterSeconds: number | undefined;
  constructor(code: ApiError['error'], message: string, retryAfterSeconds?: number) {
    super(message);
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ error: 'not_found', message: 'Not found' } satisfies ApiError),
  );
  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    if (error instanceof AppError) {
      if (error.retryAfterSeconds) reply.header('retry-after', error.retryAfterSeconds);
      return reply.code(STATUS[error.code]).send({ error: error.code, message: error.message } satisfies ApiError);
    }
    // Fastify's own errors for bad JSON, a body that is too large and similar.
    if (error.statusCode && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: 'invalid_request', message: 'Invalid request' } satisfies ApiError);
    }
    request.log.error({ err: error }, 'request failed');
    return reply.code(500).send({ error: 'internal', message: 'Something went wrong' } satisfies ApiError);
  });
}
