// Concept: one end-to-end test against the running stack. It uses the installed Chrome, so there is no browser to download.
// Start the stack first with `docker compose up -d --wait`.
import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

const env = new URL('../../.env', import.meta.url);
if (existsSync(env)) process.loadEnvFile(env);

export default defineConfig({
  testDir: '.',
  timeout: 45_000,
  workers: 2,
  fullyParallel: true,
  reporter: 'list',
  use: { actionTimeout: 10_000, baseURL: process.env['BASE_URL'] ?? 'http://localhost:8088', channel: 'chrome', trace: 'retain-on-failure' },
  outputDir: '../../test-results',
});
