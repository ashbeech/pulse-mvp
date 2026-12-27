// Concept: the real API, built with the same composition root as production,
// but with a private database copy and Redis prefix.
import { buildApp } from '@pulse/api';
import type { StreamMessage } from '@pulse/contracts';
import type { DatabaseClient } from '@pulse/database';
import { MetricsRegistry } from '@pulse/platform';
import { createDatabase } from '@pulse/database';
import { openTestDatabase, TEST_DATABASE, TEST_SEED, urlFor } from './test-database.ts';
import { silentLogger, testRedis } from './helpers.ts';

export const INTERNAL_TOKEN = 'integration-internal-token';

export async function startTestApp(name: string, options: { samplesPerSecond?: number } = {}) {
  const metrics = new MetricsRegistry();
  const database: DatabaseClient = await openTestDatabase(name, () => metrics.increment('db.queries'));
  const reporting = createDatabase({
    url: urlFor(`${TEST_DATABASE}_${name}`), max: 2, singleCore: true, onQuery: () => metrics.increment('db.queries'),
  });
  const env = await testRedis();
  const subscriberRedis = await env.connect();
  const app = buildApp({
    database, reporting, redis: env.redis, subscriberRedis, keys: env.keys, logger: silentLogger, metrics,
    sessionSecret: 'integration-test-session-secret-value', secureCookie: false, internalToken: INTERNAL_TOKEN,
    samplesPerSecond: options.samplesPerSecond ?? 100_000,
  });
  const url = await app.listen({ host: '127.0.0.1', port: 0 });

  const login = async (email: string): Promise<string> => {
    const response = await fetch(`${url}/api/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: TEST_SEED.password }),
    });
    if (!response.ok) throw new Error(`login failed with ${response.status}`);
    return response.headers.get('set-cookie')!.split(';')[0]!;
  };
  return {
    app, url, database, reporting, ...env, subscriberRedis, metrics, login,
    get: (path: string, cookie = '') => fetch(`${url}${path}`, { headers: { cookie } }),
    async stop() {
      await app.close();
      await env.close();
      await Promise.all([database.close(), reporting.close()]);
    },
  };
}
export type TestApp = Awaited<ReturnType<typeof startTestApp>>;

export type Received = { id: string | null; message: StreamMessage };

/** Opens a live stream and collects what arrives, the way a browser does. */
export async function openStream(app: TestApp, cookie: string, cursor?: string) {
  const abort = new AbortController();
  const response = await fetch(`${app.url}/api/stream${cursor ? `?cursor=${cursor}` : ''}`, { headers: { cookie }, signal: abort.signal });
  const received: Received[] = [];
  let ended = false;
  const read = async () => {
    let text = '';
    const decoder = new TextDecoder();
    for await (const chunk of response.body!) {
      text += decoder.decode(chunk, { stream: true });
      const blocks = text.split('\n\n');
      text = blocks.pop() ?? '';
      for (const block of blocks) {
        const field = (name: string) => block.split('\n').find((line) => line.startsWith(`${name}: `))?.slice(name.length + 2);
        if (field('event') === 'ping') continue;
        received.push({ id: field('id') ?? null, message: JSON.parse(field('data')!) });
      }
    }
  };
  if (response.ok) read().catch(() => {}).finally(() => (ended = true));
  return {
    response,
    received,
    events: () => received.flatMap(({ message }) => (message.kind === 'events' ? message.events : [])),
    kinds: () => received.map(({ message }) => (message.kind === 'status' ? message.status : message.kind)),
    hasEnded: () => ended,
    close: () => abort.abort(),
  };
}
