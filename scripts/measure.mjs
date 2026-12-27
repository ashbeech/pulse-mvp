// Concept: reproducible benchmarks. It presses the Lab's own buttons in a fixed order and prints every run,
// so the numbers in docs/03-measured-results.md can be checked on another machine.
import { existsSync } from 'node:fs';

const env = new URL('../.env', import.meta.url);
if (existsSync(env)) process.loadEnvFile(env);
const base = process.env.BASE_URL ?? 'http://localhost:8088';
const rounds = Number(process.argv[2] ?? 3);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const login = await fetch(`${base}/api/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'admin@acme.example', password: process.env.DEMO_PASSWORD }),
});
if (!login.ok) throw new Error(`Sign-in answered ${login.status}`);
const headers = { cookie: login.headers.get('set-cookie').split(';')[0], 'content-type': 'application/json', origin: base };

async function lab(path, body) {
  const response = await fetch(`${base}/lab-api/${path}`, body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers });
  if (!response.ok) throw new Error(`${path} answered ${response.status}: ${await response.text()}`);
  return response.json();
}

async function run(scenario, protection) {
  const { id } = await lab('scenarios', { scenario, protection });
  for (;;) {
    await wait(500);
    const found = (await lab(`state?since=${Date.now()}`)).runs.find((item) => item.id === id);
    if (found.status === 'running') continue;
    if (found.status === 'failed') throw new Error(found.summary);
    return found.load;
  }
}

const row = (name, load) => console.log([
  name, load.requests, load.succeeded, load.refused, load.failed, load.requestsPerSecond, load.historyQueries, load.p50, load.p95, load.p99,
  load.essential ? `${load.essential.succeeded} ok, ${load.essential.failed} failed, p95 ${load.essential.p95} ms` : '',
].join(' | '));

console.log('run | requests | answered | refused | failed | per second | history queries | p50 ms | p95 ms | p99 ms | snapshot');
// Alternating the two settings stops a slow drift, such as heat, from favouring one of them.
for (let round = 1; round <= rounds; round += 1) {
  row(`stampede off ${round}`, await run('dashboard_stampede', false));
  row(`stampede on ${round}`, await run('dashboard_stampede', true));
}
row('overload', await run('overload', true));
