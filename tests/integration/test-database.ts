// Concept: test isolation. Integration tests use their own database, `pulse_test`,
// so they cannot read or damage the data of a running demo.
import { createDatabase, type DatabaseClient } from '@pulse/database';

const port = process.env['POSTGRES_PORT'] ?? '55432';
const password = process.env['POSTGRES_PASSWORD'] ?? 'pulse-dev-only';

export const TEST_DATABASE = 'pulse_test';
export const urlFor = (database: string) =>
  `postgres://pulse:${encodeURIComponent(password)}@127.0.0.1:${port}/${database}`;

export const openTestDatabase = (): DatabaseClient => createDatabase({ url: urlFor(TEST_DATABASE), max: 5 });

export const TEST_SEED = {
  password: 'integration-test-password',
  agentTokens: { acme: 'acme-integration-test-token', globex: 'globex-integration-test-token' },
};
