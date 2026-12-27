// Concept: start every test run from an empty database, built by the same migrations and seed as the demo.
// It only ever drops `pulse_test`.
import pg from 'pg';
import { runMigrations, seed } from '@pulse/database';
import { openTestDatabase, TEST_DATABASE, TEST_SEED, urlFor } from './test-database.ts';

export default async function setup(): Promise<void> {
  const admin = new pg.Client({ connectionString: urlFor('postgres') });
  await admin.connect().catch((error: unknown) => {
    throw new Error('Postgres is not reachable. Run: docker compose up -d postgres redis', { cause: error });
  });
  await admin.query(`drop database if exists ${TEST_DATABASE} with (force)`);
  await admin.query(`create database ${TEST_DATABASE}`);
  await admin.end();

  const database = openTestDatabase();
  try {
    await runMigrations(database.db);
    await seed(database.db, TEST_SEED);
  } finally {
    await database.close();
  }
}
