// Concept: the simulator's clock. Every 300 ms it takes the next slot of machines, reads their signals
// and gives the samples to that organisation's sender.
import { z } from 'zod';
import { createLogger, InternalEnvSchema, loadConfig, MetricsRegistry, onShutdown, TUNING } from '@pulse/platform';
import type { TelemetrySample } from '@pulse/contracts';
import { startControlServer } from './control.ts';
import { createFleet, SLOTS } from './fleet.ts';
import { Scenarios } from './scenarios.ts';
import { Sender } from './sender.ts';

const config = loadConfig(
  InternalEnvSchema.extend({ INGEST_URL: z.url(), ACME_AGENT_TOKEN: z.string(), GLOBEX_AGENT_TOKEN: z.string() }),
);
const logger = createLogger('simulator');
const metrics = new MetricsRegistry();
const scenarios = new Scenarios();
const tokens = { acme: config.ACME_AGENT_TOKEN, globex: config.GLOBEX_AGENT_TOKEN };
const tickMs = TUNING.telemetry.intervalMs / SLOTS;

const agents = createFleet().map((group) => ({
  ...group,
  sender: new Sender({ url: config.INGEST_URL, token: tokens[group.organisation.slug], metrics }),
  previous: [] as TelemetrySample[],
}));

let slot = 0;
const timer = setInterval(() => {
  const now = Date.now();
  for (const agent of agents) {
    const samples: TelemetrySample[] = [];
    const repeat = scenarios.multiplier(now);
    for (const machine of agent.slots[slot] ?? []) {
      if (scenarios.isDisconnected(machine.id, now)) continue;
      const override = scenarios.cpuOverride(machine.id, now);
      for (let i = 0; i < repeat; i += 1) samples.push(machine.signal.next(now, override));
    }
    if (scenarios.isDuplicating(agent.organisation.id, now)) {
      // Exact repeats of the last batch, plus new samples that are ten seconds late.
      const late = samples.map((sample) => ({
        ...sample,
        sequence: sample.sequence - 10_000,
        measuredAt: new Date(now - 10_000).toISOString(),
      }));
      agent.sender.enqueue([...agent.previous, ...late]);
    }
    agent.previous = samples;
    agent.sender.enqueue(samples);
  }
  slot = (slot + 1) % SLOTS;
}, tickMs);

const server = startControlServer(config.INTERNAL_PORT, config.INTERNAL_TOKEN, scenarios, metrics);
onShutdown(logger, async () => {
  clearInterval(timer);
  server.close();
});
logger.info({ machines: agents.reduce((sum, agent) => sum + agent.machines.length, 0) }, 'simulator started');
