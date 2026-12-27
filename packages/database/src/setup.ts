// Concept: a one-shot setup job. Compose runs it to completion before any service starts,
// so three API replicas never race to migrate the same database.
import { createLogger, DatabaseEnvSchema, loadConfig, SeedEnvSchema } from '@pulse/platform';
import { createDatabase } from './client.ts';
import { runMigrations } from './migrate.ts';
import { seed } from './seed.ts';

const logger = createLogger('setup');
const config = loadConfig(DatabaseEnvSchema.extend(SeedEnvSchema.shape));
const database = createDatabase({ url: config.DATABASE_URL, max: 2, statementTimeoutMs: 0, onError: (error) => logger.error(error) });

try {
  await runMigrations(database.db);
  logger.info('migrations applied');
  const result = await seed(database.db, {
    password: config.DEMO_PASSWORD,
    agentTokens: { acme: config.ACME_AGENT_TOKEN, globex: config.GLOBEX_AGENT_TOKEN, enrolment: config.ACME_ENROLMENT_TOKEN },
  });
  logger.info(result, 'seed complete');
} finally {
  await database.close();
}
