// Concept: a small control API for the Lab. It accepts only the scenarios defined in scenarios.ts,
// needs the internal token and is not reachable through Nginx.
import type { Server } from 'node:http';
import { startInternalServer, type MetricsRegistry } from '@pulse/platform';
import { ScenarioCommandSchema, type Scenarios } from './scenarios.ts';

export function startControlServer(port: number, token: string, scenarios: Scenarios, metrics: MetricsRegistry): Server {
  return startInternalServer(port, token, {
    'GET /internal/metrics': () => metrics.snapshot(),
    'POST /internal/scenario': (body) => scenarios.apply(ScenarioCommandSchema.parse(body)),
  });
}
