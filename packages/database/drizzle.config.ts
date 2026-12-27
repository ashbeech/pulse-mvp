// Concept: migrations are generated from the schema, then committed and reviewed as plain SQL.
// Generation compares files only, so it needs no database connection.
import { defineConfig } from 'drizzle-kit';

export default defineConfig({ dialect: 'postgresql', schema: './src/schema.ts', out: './migrations' });
