// Concept: enrol once, then report with a credential that belongs to this machine alone.
// Run it with `pnpm agent` and this computer appears in the Acme fleet beside the simulated ones.
import { existsSync } from 'node:fs';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { EnrolResponseSchema } from '@pulse/contracts';
import { createLogger, loadConfig, onShutdown, runLoop, TUNING } from '@pulse/platform';
import { Collector, describeMachine } from './collect.ts';

const root = new URL('../../../', import.meta.url);
const env = new URL('.env', root);
if (existsSync(env)) process.loadEnvFile(env);
const config = loadConfig(
  z.object({ PULSE_URL: z.url().default('http://localhost:8088'), ACME_ENROLMENT_TOKEN: z.string().min(24), AGENT_LOCATION: z.string().default('This desk') }),
);
const logger = createLogger('agent');
const credentialsFile = fileURLToPath(new URL('.pulse-agent.json', root));

const post = (path: string, token: string, body: object) =>
  fetch(`${config.PULSE_URL}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body), signal: AbortSignal.timeout(5_000),
  });

type Credentials = z.infer<typeof EnrolResponseSchema>;

async function readCredentials(): Promise<Credentials | null> {
  if (!existsSync(credentialsFile)) return null;
  return EnrolResponseSchema.safeParse(JSON.parse(await readFile(credentialsFile, 'utf8'))).data ?? null;
}

async function enrol(): Promise<Credentials> {
  const machine = describeMachine(config.AGENT_LOCATION);
  const response = await post('/api/agents/enrol', config.ACME_ENROLMENT_TOKEN, machine);
  if (!response.ok) throw new Error(`Enrolment answered ${response.status}`);
  const credentials = EnrolResponseSchema.parse(await response.json());
  // Only this user can read the file. The mode is set again in case the file already existed.
  await writeFile(credentialsFile, JSON.stringify(credentials), { mode: 0o600 });
  await chmod(credentialsFile, 0o600);
  logger.info({ hostname: machine.hostname, machineId: credentials.machineId }, 'enrolled');
  return credentials;
}

const collector = new Collector();
const stop = new AbortController();
let credentials = await readCredentials();

const loop = runLoop('report', stop.signal, logger, async () => {
  credentials ??= await enrol();
  const sample = await collector.sample(credentials.machineId);
  const startedAt = performance.now();
  let status = 0;
  try {
    status = (await post('/api/ingest/telemetry', credentials.token, { samples: [sample] })).status;
  } finally {
    collector.recordRequest(status === 200, performance.now() - startedAt);
  }
  // The token was revoked, or the demo database was rebuilt. Enrolling again fixes both.
  if (status === 401 || status === 403) credentials = null;
  else if (status !== 200) throw new Error(`Report answered ${status}`);
  return TUNING.telemetry.intervalMs;
}, TUNING.telemetry.intervalMs);

onShutdown(logger, async () => {
  stop.abort();
  await loop;
});
logger.info({ url: config.PULSE_URL }, 'agent started');
