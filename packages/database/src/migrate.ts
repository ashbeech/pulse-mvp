// Concept: apply committed SQL migrations in order. Drizzle records what has already run,
// so running this again does nothing.
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { Database } from './client.ts';

export function runMigrations(db: Database): Promise<void> {
  return migrate(db, { migrationsFolder: fileURLToPath(new URL('../migrations', import.meta.url)) });
}
