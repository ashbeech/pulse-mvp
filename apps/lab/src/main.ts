// Concept: process entry point for the Lab. It is for a local machine only and must never be deployed,
// because it can reach the Docker proxy.
import { z } from 'zod';
import { createLogger, InternalEnvSchema, loadConfig, onShutdown, SessionEnvSchema } from '@pulse/platform';
import { buildLabApp } from './app.ts';
import { DockerControl } from './chaos/docker.ts';
import { Scraper } from './metrics/scraper.ts';
import { ScenarioRunner } from './scenarios.ts';

const logger = createLogger('lab');
const config = loadConfig(
  InternalEnvSchema.extend(SessionEnvSchema.shape).extend({
    DOCKER_PROXY_URL: z.url(), COMPOSE_PROJECT: z.string().min(1), TARGET_URL: z.url(), SIMULATOR_URL: z.url(),
  }),
);
const docker = new DockerControl(config.DOCKER_PROXY_URL, config.COMPOSE_PROJECT);
const scraper = new Scraper(docker, config.INTERNAL_TOKEN, logger);
const runner = new ScenarioRunner({
  docker, scraper, logger, targetUrl: config.TARGET_URL, simulatorUrl: config.SIMULATOR_URL, internalToken: config.INTERNAL_TOKEN,
});
const app = buildLabApp({ runner, scraper, sessionSecret: config.SESSION_SECRET, logger });

scraper.start();
onShutdown(logger, async () => {
  scraper.stop();
  await app.close();
});
await app.listen({ host: '0.0.0.0', port: config.INTERNAL_PORT });
