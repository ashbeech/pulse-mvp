// Concept: test isolation. Setup builds one template database, and each test file gets its own copy.
// Files can run in parallel, and none of them can touch the data of a running demo.
import pg from 'pg';
import { createDatabase, type DatabaseClient } from '@pulse/database';

const port = process.env['POSTGRES_PORT'] ?? '55432';
const password = process.env['POSTGRES_PASSWORD'] ?? 'pulse-dev-only';

export const TEST_DATABASE = 'pulse_test';
export const urlFor = (database: string) =>
  `postgres://pulse:${encodeURIComponent(password)}@127.0.0.1:${port}/${database}`;

export async function runAsAdmin(...statements: string[]): Promise<void> {
  const admin = new pg.Client({ connectionString: urlFor('postgres') });
  await admin.connect();
  try {
    for (const statement of statements) await admin.query(statement);
  } finally {
    await admin.end();
  }
}

/** Copies the seeded template, which takes well under a second. */
export async function openTestDatabase(name: string, onQuery?: () => void): Promise<DatabaseClient> {
  const copy = `${TEST_DATABASE}_${name}`;
  await runAsAdmin(`drop database if exists ${copy} with (force)`, `create database ${copy} template ${TEST_DATABASE} strategy file_copy`);
  return createDatabase({ url: urlFor(copy), max: 5, ...(onQuery ? { onQuery } : {}) });
}

export const TEST_SEED = {
  password: 'integration-test-password',
  agentTokens: { acme: 'acme-integration-test-token', globex: 'globex-integration-test-token', enrolment: 'acme-integration-enrolment-token' },
};
