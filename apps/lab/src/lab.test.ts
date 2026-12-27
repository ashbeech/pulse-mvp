// Concept: test the dangerous parts hardest. Requests to Docker go to a fake server, and the tests check
// exactly which containers it was asked to change.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLogger, createSessionCodec, MetricsRegistry, stableUuid } from '@pulse/platform';
import { buildLabApp, isSameOrigin } from './app.ts';
import { controllableService, PROJECT_LABEL, SERVICE_LABEL } from './chaos/allowlist.ts';
import { DockerControl } from './chaos/docker.ts';
import { exactPercentile } from './load/runner.ts';
import { toPoint, type Scrape } from './metrics/aggregate.ts';
import { ScenarioRunner } from './scenarios.ts';
import { Scraper } from './metrics/scraper.ts';

const PROJECT = 'pulse-mvp';
const hex = (n: number) => n.toString(16).repeat(64).slice(0, 64);
const container = (n: number, service: string, state = 'running', project = PROJECT) => ({
  Id: hex(n), Names: [`/${project}-${service}-${n}`], State: state,
  Labels: { [PROJECT_LABEL]: project, [SERVICE_LABEL]: service }, NetworkSettings: { Networks: { default: { IPAddress: `10.0.0.${n}` } } },
});
const logger = createLogger('test', { write: () => {} });

describe('allowlist', () => {
  it('matches only this project and the three services', () => {
    const labels = (project: string, service: string) => ({ [PROJECT_LABEL]: project, [SERVICE_LABEL]: service });
    expect(['api', 'redis', 'worker'].map((service) => controllableService(labels(PROJECT, service), PROJECT))).toEqual(['api', 'redis', 'worker']);
    for (const service of ['postgres', 'nginx', 'lab', 'docker-proxy', 'API', '']) expect(controllableService(labels(PROJECT, service), PROJECT)).toBeNull();
    expect(controllableService(labels('ll-wp13-staging', 'worker'), PROJECT)).toBeNull();
    expect(controllableService({}, PROJECT)).toBeNull();
  });
});

describe('with a fake Docker', () => {
  let calls: string[];
  let close: () => void;
  let docker: DockerControl;
  beforeEach(async () => {
    calls = [];
    // Includes another project's worker, as if the label filter had been ignored.
    const containers = [
      container(1, 'api'), container(2, 'api'), container(3, 'redis'), container(4, 'worker', 'exited'),
      container(5, 'postgres'), container(6, 'worker', 'running', 'other-project'),
    ];
    const server = createServer((request, response) => {
      if (request.method === 'POST') {
        calls.push(request.url!);
        response.writeHead(204).end();
      } else response.end(JSON.stringify(containers));
    }).listen(0);
    close = () => server.close();
    docker = new DockerControl(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, PROJECT);
  });
  afterEach(() => close());

  it("lists this project only, and never another project's containers", async () => {
    expect((await docker.list()).map((item) => item.name)).toEqual(['api-1', 'api-2', 'postgres-5', 'redis-3', 'worker-4']);
  });

  it('stops only the named service, and starts only what is stopped', async () => {
    await docker.stop('redis');
    await docker.stop('api', 'api-2');
    await docker.start('worker');
    await docker.start('redis');
    expect(calls).toEqual([`/containers/${hex(3)}/stop`, `/containers/${hex(2)}/stop`, `/containers/${hex(4)}/start`]);
  });

  it('refuses the service names it does not control, whatever the types say', async () => {
    expect(await docker.stop('postgres' as never)).toEqual([]);
    expect(calls).toEqual([]);
  });

  describe('the Lab API', () => {
    const secret = 'a-lab-test-secret-that-is-long-enough';
    const identity = { userId: stableUuid('u'), organisationId: stableUuid('org:acme'), role: 'admin', isOperator: true } as const;
    const setup = async () => {
      const scraper = new Scraper(docker, 'token', logger);
      const runner = new ScenarioRunner({ docker, scraper, logger, targetUrl: 'http://127.0.0.1:1', simulatorUrl: 'http://127.0.0.1:1', internalToken: 't' });
      const app = buildLabApp({ runner, scraper, sessionSecret: secret, logger });
      const codec = createSessionCodec(secret);
      const cookies = { operator: await codec.seal(identity), admin: await codec.seal({ ...identity, isOperator: false }) };
      const post = (url: string, options: { cookie?: string; origin?: string; body?: object } = {}) =>
        app.inject({
          method: 'POST', url, payload: options.body ?? {},
          headers: { host: 'localhost:8088', origin: options.origin ?? 'http://localhost:8088', cookie: `pulse_session=${options.cookie ?? ''}` },
        });
      return { app, runner, cookies, post };
    };

    it('needs an operator, not just an administrator, and a request from its own site', async () => {
      const { app, cookies, post } = await setup();
      const body = { scenario: 'stop_redis' };
      const statuses = [
        await post('/lab-api/scenarios', { body }),
        await post('/lab-api/scenarios', { body, cookie: cookies.admin }),
        await post('/lab-api/scenarios', { body, cookie: cookies.operator, origin: 'https://evil.example' }),
        await app.inject({ url: '/lab-api/state', headers: { cookie: `pulse_session=${cookies.admin}` } }),
        await post('/lab-api/services/postgres/start', { cookie: cookies.operator }),
      ].map((response) => response.statusCode);
      expect(statuses).toEqual([401, 403, 403, 403, 400]);
      expect(calls).toEqual([]);
    });

    it('runs one scenario at a time', async () => {
      const { cookies, post, runner } = await setup();
      // Holds the first scenario open, so it cannot finish before the second request on a busy machine.
      const held = Promise.withResolvers<string[]>();
      const stop = vi.spyOn(docker, 'stop').mockReturnValueOnce(held.promise);
      const first = await post('/lab-api/scenarios', { body: { scenario: 'stop_redis' }, cookie: cookies.operator });
      const second = await post('/lab-api/scenarios', { body: { scenario: 'stop_worker' }, cookie: cookies.operator });
      expect([first.statusCode, second.statusCode]).toEqual([200, 409]);
      expect(stop).toHaveBeenCalledOnce();
      held.resolve([]);
      await expect.poll(() => runner.runs[0]?.status).toBe('done');
      await runner.startService('redis');
      expect(runner.restoreAt).toBeNull();
    });

    it('starts everything again by itself after two minutes', async () => {
      const { runner, cookies } = await setup();
      const restore = vi.spyOn(runner, 'restore').mockResolvedValue();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        runner.start('stop_redis', true, { session: { ...identity, expiresAt: new Date() }, cookie: cookies.operator });
        vi.advanceTimersByTime(119_000);
        expect(restore).not.toHaveBeenCalled();
        vi.advanceTimersByTime(2_000);
        expect(restore).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe('origin check', () => {
  it('needs an exact host match', () => {
    expect(isSameOrigin('http://localhost:8088', 'localhost:8088')).toBe(true);
    for (const origin of [undefined, 'null', 'http://localhost:9999', 'http://localhost:8088.evil.example']) expect(isSameOrigin(origin, 'localhost:8088')).toBe(false);
  });
});

describe('aggregation', () => {
  const replica = (requests: number, latencies: number[]) => {
    const registry = new MetricsRegistry();
    registry.increment('http.read.requests', requests);
    latencies.forEach((value) => registry.observe('http.read', value));
    registry.gauge('sse.connections', () => requests);
    return registry.snapshot();
  };
  const scrape = (at: number, replicas: Scrape['replicas'], relay: Scrape['relay'] = null): Scrape => ({ at, replicas, relay });

  it('adds rates over replicas and handles one that restarted, appeared or disappeared', () => {
    const point = toPoint([
      scrape(0, { a: replica(100, []), b: replica(500, []), gone: replica(900, []) }),
      scrape(1_000, { a: replica(130, []), b: replica(20, []), added: replica(400, []) }),
    ])!;
    expect(point.readsPerSecond).toBe(50);
    expect(point.connections).toEqual({ a: 130, b: 20, added: 400 });
  });

  it('reports null, not zero, for what it could not measure', () => {
    const point = toPoint([scrape(0, { a: replica(1, []) }), scrape(1_000, { a: replica(1, []) })])!;
    expect([point.p95, point.outboxDepth, point.alertsLag, point.cacheHitPercent]).toEqual([null, null, null, null]);
    expect(toPoint([scrape(0, {})])).toBeNull();
  });

  it('calculates exact percentiles from raw times', () => {
    const times = Array.from({ length: 100 }, (_, i) => 100 - i);
    expect([0.5, 0.95, 0.99, 1].map((q) => exactPercentile(times, q))).toEqual([50, 95, 99, 100]);
    expect(exactPercentile([], 0.5)).toBeNull();
  });
});
