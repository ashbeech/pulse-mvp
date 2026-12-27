// Concept: measure recovery from the client side. It opens many live streams, and you break something while it runs.
// Usage: node scripts/measure-reconnect.mjs 20    then, in another terminal: docker stop pulse-mvp-api-2
import { existsSync } from 'node:fs';

const env = new URL('../.env', import.meta.url);
if (existsSync(env)) process.loadEnvFile(env);
const base = process.env.BASE_URL ?? 'http://localhost:8088';
const seconds = Number(process.argv[2] ?? 20);
const CLIENTS = 40;

const login = await fetch(`${base}/api/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'viewer@acme.example', password: process.env.DEMO_PASSWORD }),
});
if (!login.ok) throw new Error(`Sign-in answered ${login.status}`);
const cookie = login.headers.get('set-cookie').split(';')[0];
const endsAt = Date.now() + seconds * 1_000;
const totals = { reconnects: 0, resyncs: 0, degraded: 0, recoveryMs: [] };

async function client() {
  let { cursor } = await (await fetch(`${base}/api/fleet/snapshot`, { headers: { cookie } })).json();
  const newest = new Map();
  let lostAt = 0;
  while (Date.now() < endsAt) {
    try {
      const signal = AbortSignal.timeout(Math.max(1, endsAt - Date.now()));
      const response = await fetch(`${base}/api/stream?cursor=${cursor}`, { headers: { cookie }, signal });
      if (!response.ok) throw new Error(`stream answered ${response.status}`);
      const decoder = new TextDecoder();
      let text = '';
      for await (const chunk of response.body) {
        text += decoder.decode(chunk, { stream: true });
        const blocks = text.split('\n\n');
        text = blocks.pop();
        for (const block of blocks) {
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (!data || block.startsWith('event: ping')) continue;
          const message = JSON.parse(data);
          if (message.kind === 'resync') totals.resyncs += 1;
          if (message.status === 'degraded') totals.degraded += 1;
          if (message.kind !== 'events') continue;
          cursor = /^id: (.*)$/m.exec(block)?.[1] ?? cursor;
          if (lostAt) totals.recoveryMs.push(Date.now() - lostAt);
          lostAt = 0;
          for (const event of message.events) if (event.type === 'telemetry.received') newest.set(event.machineId, Date.parse(event.payload.measuredAt));
        }
      }
      throw new Error('stream closed');
    } catch {
      if (Date.now() >= endsAt) break;
      totals.reconnects += 1;
      lostAt ||= Date.now();
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 1_000));
    }
  }
  return { machines: newest.size, oldestMs: Date.now() - Math.min(...newest.values()) };
}

const clients = await Promise.all(Array.from({ length: CLIENTS }, client));
console.log({
  clients: CLIENTS,
  reconnects: totals.reconnects,
  resyncs: totals.resyncs,
  toldItWasDegraded: totals.degraded,
  slowestRecoveryMs: totals.recoveryMs.length > 0 ? Math.max(...totals.recoveryMs) : null,
  fewestMachinesSeen: Math.min(...clients.map((item) => item.machines)),
  oldestReadingAtEndMs: Math.max(...clients.map((item) => item.oldestMs)),
});
