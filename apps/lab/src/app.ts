// Concept: a privileged service with narrow doors. Every request needs an operator's session, and every change
// must come from this site's own pages. Being an administrator of one customer is not enough.
import cookie from '@fastify/cookie';
import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ControllableServiceSchema, StartScenarioSchema, type ApiError, type LabState } from '@pulse/contracts';
import { createSessionCodec, SESSION_COOKIE, type Logger } from '@pulse/platform';
import { LabBusyError, type ScenarioRunner } from './scenarios.ts';
import type { Scraper } from './metrics/scraper.ts';

export type LabAppOptions = { runner: ScenarioRunner; scraper: Scraper; sessionSecret: string; logger: Logger };

class Refusal extends Error {
  readonly status: number;
  readonly code: ApiError['error'];
  constructor(status: number, code: ApiError['error'], message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** The browser sets Origin and a page cannot change it, so another site cannot send these requests. */
export function isSameOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function buildLabApp({ runner, scraper, sessionSecret, logger }: LabAppOptions): FastifyInstance {
  const app = Fastify({ loggerInstance: logger as FastifyBaseLogger, logController: new LogController({ disableRequestLogging: true }), bodyLimit: 16 * 1024 });
  app.register(cookie);
  const sessions = createSessionCodec(sessionSecret);

  const requireOperator = async (request: FastifyRequest) => {
    const value = request.cookies[SESSION_COOKIE];
    const session = await sessions.open(value);
    if (!session || !value) throw new Refusal(401, 'unauthenticated', 'Sign in first');
    if (!session.isOperator) throw new Refusal(403, 'forbidden', 'The Lab is for operators only');
    if (request.method !== 'GET' && !isSameOrigin(request.headers.origin, request.headers.host)) {
      throw new Refusal(403, 'forbidden', 'This request came from another site');
    }
    return { session, cookie: value };
  };

  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    const send = (status: number, code: ApiError['error'], message: string) => reply.code(status).send({ error: code, message } satisfies ApiError);
    if (error instanceof Refusal) return send(error.status, error.code, error.message);
    if (error instanceof LabBusyError) return send(409, 'conflict', error.message);
    if (error instanceof z.ZodError || (error.statusCode && error.statusCode < 500)) return send(400, 'invalid_request', 'Invalid request');
    request.log.error({ err: error }, 'lab request failed');
    return send(500, 'internal', 'The Lab could not do that');
  });

  app.get('/internal/health', async () => ({ status: 'ok' }));

  app.get('/lab-api/state', async (request): Promise<LabState> => {
    await requireOperator(request);
    const { since } = z.object({ since: z.coerce.number().default(0) }).parse(request.query);
    return {
      containers: scraper.containers.map(({ name, service, running }) => ({ name, service, running })),
      runs: runner.runs,
      restoreAt: runner.restoreAt,
      points: scraper.points.filter((point) => point.at > since),
    };
  });

  app.post('/lab-api/scenarios', async (request) => {
    const caller = await requireOperator(request);
    const { scenario, protection } = StartScenarioSchema.parse(request.body);
    return runner.start(scenario, protection, caller);
  });

  app.post('/lab-api/services/:service/start', async (request) => {
    await requireOperator(request);
    await runner.startService(z.object({ service: ControllableServiceSchema }).parse(request.params).service);
    return { ok: true };
  });

  app.post('/lab-api/restore', async (request) => {
    await requireOperator(request);
    await runner.restore();
    return { ok: true };
  });

  return app;
}
