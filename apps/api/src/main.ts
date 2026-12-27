// Concept: process entry point. It loads config, builds the app and handles shutdown.
// It holds no request logic, so tests never need this file.
import { createDatabase } from '@pulse/database';
import { createLogger, DatabaseEnvSchema, InternalEnvSchema, loadConfig, onShutdown } from '@pulse/platform';
import { buildApp } from './app.ts';

const logger = createLogger('api');
const config = loadConfig(DatabaseEnvSchema.extend(InternalEnvSchema.shape));
const database = createDatabase({
  url: config.DATABASE_URL,
  max: config.DATABASE_POOL_MAX,
  onError: (error) => logger.warn({ err: error.message }, 'idle database connection failed'),
});
const app = buildApp({ database, logger, internalToken: config.INTERNAL_TOKEN });

onShutdown(logger, async () => {
  await app.close();
  await database.close();
});
await app.listen({ host: '0.0.0.0', port: 3_000 });
