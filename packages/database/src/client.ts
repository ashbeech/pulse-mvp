// Concept: bounded connection pooling. Each process gets a fixed number of connections,
// so adding replicas cannot exhaust Postgres without someone changing this number.
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.ts';

export type Database = NodePgDatabase<typeof schema>;
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

export type DatabaseClient = { db: Database; pool: pg.Pool; close: () => Promise<void> };

export type DatabaseOptions = {
  url: string;
  max?: number;
  /** An idle connection can fail when Postgres restarts. Without a handler that would crash the process. */
  onError?: (error: Error) => void;
  /** Called once per statement, for the query counter. */
  onQuery?: () => void;
  /** Keeps each query on one CPU core, so a few slow reports cannot take over the database server. */
  singleCore?: boolean;
  /** Requests must fail quickly. The setup job passes 0, because copying a large table can take minutes. */
  statementTimeoutMs?: number;
};

export function createDatabase({ url, max = 10, onError = () => {}, onQuery = () => {}, singleCore = false, statementTimeoutMs = 15_000 }: DatabaseOptions): DatabaseClient {
  const pool = new pg.Pool({
    connectionString: url, max, connectionTimeoutMillis: 5_000, statement_timeout: statementTimeoutMs,
    ...(singleCore ? { options: '-c max_parallel_workers_per_gather=0' } : {}),
  });
  pool.on('error', onError);
  return { db: drizzle(pool, { schema, logger: { logQuery: onQuery } }), pool, close: () => pool.end() };
}
