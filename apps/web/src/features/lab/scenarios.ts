// Concept: the page describes each experiment before it runs. Saying what should happen first makes
// the result a test of the design, not just a demonstration.
import type { ControllableService, LabScenario } from '@pulse/contracts';

export type ScenarioInfo = {
  scenario: LabScenario;
  title: string;
  expect: string;
  /** Set when the scenario leaves a service stopped until someone starts it. */
  stops?: ControllableService;
};

export const SCENARIO_GROUPS: { title: string; items: ScenarioInfo[] }[] = [
  {
    title: 'Failure',
    items: [
      { scenario: 'stop_api_replica', title: 'API replica', stops: 'api', expect: 'Its browsers reconnect to another replica and replay what they missed.' },
      { scenario: 'stop_redis', title: 'Redis', stops: 'redis', expect: 'Dashboards switch to polling. Events wait in Postgres, then drain.' },
      { scenario: 'stop_worker', title: 'Worker', stops: 'worker', expect: 'Readings age on screen. Events wait in the stream, then drain.' },
    ],
  },
  {
    title: 'Load',
    items: [
      { scenario: 'ingest_flood', title: 'Ingest flood, 10x', expect: 'Each replica refuses the excess. Agents back off and send only their newest reading.' },
      { scenario: 'dashboard_stampede', title: 'Dashboard stampede', expect: '200 connections ask for the same history. Compare database queries and p95.' },
      { scenario: 'overload', title: 'Overload', expect: 'History is refused so that the snapshot and live stream keep working.' },
    ],
  },
  {
    title: 'Data',
    items: [
      { scenario: 'cpu_spike', title: 'CPU spike', expect: 'One alert opens after 15 seconds and closes after 15 seconds of recovery.' },
      { scenario: 'disconnect_machines', title: 'Disconnect 50 machines', expect: 'They turn offline after 15 seconds, then come back.' },
      { scenario: 'duplicates_out_of_order', title: 'Duplicate and late readings', expect: 'Duplicates are dropped and late readings never replace newer ones.' },
      { scenario: 'cross_tenant_attempt', title: 'Cross-tenant attempt', expect: 'The other organisation answers 404 and none of its events arrive.' },
    ],
  },
];

export const SCENARIO_TITLES = Object.fromEntries(
  SCENARIO_GROUPS.flatMap((group) => group.items.map((item) => [item.scenario, item.stops ? `Stop ${item.title === 'Worker' ? 'worker' : item.title}` : item.title])),
) as Record<LabScenario, string>;
