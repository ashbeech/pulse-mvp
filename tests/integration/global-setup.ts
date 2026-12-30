// Concept: every test run starts from an empty database, built by the same migrations and seed as the demo.
// It only ever drops databases whose names start with `pulse_test`.
import { sql } from 'drizzle-orm';
import type { TestProject } from 'vitest/node';
import { createDatabase, runMigrations, seed } from '@pulse/database';
import { runAsAdmin, TEST_DATABASE, TEST_SEED, urlFor } from './test-database.ts';

declare module 'vitest' {
  interface ProvidedContext {
    seedStartedAt: string;
  }
}

export default async function setup(project: TestProject): Promise<void> {
  await runAsAdmin(`drop database if exists ${TEST_DATABASE} with (force)`, `create database ${TEST_DATABASE}`).catch(
    (error: unknown) => {
      throw new Error('Postgres is not reachable. Run: docker compose up -d postgres redis', { cause: error });
    },
  );
  const database = createDatabase({ url: urlFor(TEST_DATABASE), max: 5, statementTimeoutMs: 0 });
  try {
    await runMigrations(database.db);
    // The database's own clock, so tests can check the age of seeded data without depending on how long the run takes.
    const { rows } = await database.db.execute<{ at: string }>(sql`select now()::text as at`);
    project.provide('seedStartedAt', rows[0]!.at);
    await seed(database.db, TEST_SEED);
  } finally {
    await database.close();
  }
}
