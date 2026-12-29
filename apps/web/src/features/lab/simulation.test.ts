// Concept: a simulation still makes claims about the design, so its behaviour is tested like the real thing.
// Time is passed in, so minutes of simulated failure take no time to check.
import { describe, expect, it } from 'vitest';
import { LabRunSchema, LabScenarioSchema, LabStateSchema } from '@pulse/contracts';
import { LabSimulation } from './simulation.ts';

const START = 1_800_000_000_000;
function setup() {
  let now = START;
  const lab = new LabSimulation(() => now);
  const wait = (seconds: number) => {
    now += seconds * 1_000;
    return lab.state(0);
  };
  return { lab, wait, last: () => lab.state(0).points.at(-1)! };
}

describe('the simulated Lab', () => {
  it('opens with a minute and a half of normal running, and gives only new points after that', () => {
    const { lab, wait } = setup();
    const { points, runs } = lab.state(0);
    expect(points).toHaveLength(90);
    expect(points.every((point) => point.outboxDepth === 0 && point.alertsLag === 0 && point.refusedReadsPerSecond === 0)).toBe(true);
    expect(runs).toEqual([]);
    wait(3);
    expect(lab.state(points.at(-1)!.at).points).toHaveLength(3);
  });

  it.each(LabScenarioSchema.options)('%s matches the contract of the real Lab at every stage', (scenario) => {
    const { lab, wait } = setup();
    LabRunSchema.parse(lab.start({ scenario }));
    LabStateSchema.parse(wait(4));
    const end = LabStateSchema.parse(wait(40));
    expect(end.runs[0]).toMatchObject({ scenario, status: 'done' });
  });

  it('holds events in Postgres while Redis is down, then drains them', () => {
    const { lab, wait, last } = setup();
    lab.start({ scenario: 'stop_redis' });
    expect(wait(9).containers.find((item) => item.service === 'redis')?.running).toBe(false);
    expect(last()).toMatchObject({ outboxDepth: 9 * 333, alertsLag: null });
    lab.startService('redis');
    wait(3);
    expect(last()).toMatchObject({ outboxDepth: 0, alertsLag: 0 });
    expect(lab.state(0).restoreAt).toBeNull();
  });

  it('holds events in the stream while the worker is down, and the delay grows', () => {
    const { lab, wait, last } = setup();
    lab.start({ scenario: 'stop_worker' });
    wait(20);
    expect(last()).toMatchObject({ outboxDepth: 0, alertsLag: 20 * 333 });
    expect(lab.delay.at(-1)![1]).toBeGreaterThan(20);
    lab.startService('worker');
    wait(4);
    expect(last().alertsLag).toBe(0);
    expect(lab.delay.at(-1)![1]).toBeLessThan(1);
  });

  it('moves the browsers of a stopped replica and loses none', () => {
    const { lab, wait, last } = setup();
    lab.start({ scenario: 'stop_api_replica' });
    wait(2);
    expect(last().connections).toEqual({ 'api-1': 20, 'api-3': 20 });
    expect(last().eventLoopLagMs).not.toHaveProperty('api-2');
    lab.startService('api');
    wait(1);
    expect(last().connections).toEqual({ 'api-1': 20, 'api-2': 0, 'api-3': 20 });
  });

  it('restores itself after two minutes, even if the tab was hidden', () => {
    const { lab, wait } = setup();
    lab.start({ scenario: 'stop_redis' });
    lab.start({ scenario: 'stop_worker' });
    expect(wait(119).containers.filter((item) => !item.running)).toHaveLength(2);
    expect(wait(10).containers.every((item) => item.running)).toBe(true);
    // Hours later it still answers, with a limited number of points.
    expect(wait(20_000).points.length).toBeLessThanOrEqual(600);
  });

  it('runs one timed scenario at a time', () => {
    const { lab, wait } = setup();
    lab.start({ scenario: 'overload' });
    expect(() => lab.start({ scenario: 'cpu_spike' })).toThrow('Another scenario is still running');
    wait(16);
    expect(() => lab.start({ scenario: 'cpu_spike' })).not.toThrow();
  });

  it('shows far fewer database queries with protection on', () => {
    const { lab, wait } = setup();
    lab.start({ scenario: 'dashboard_stampede', protection: false });
    wait(11);
    lab.start({ scenario: 'dashboard_stampede', protection: true });
    const [on, off] = wait(11).runs;
    expect([on?.load?.historyQueries, off?.load?.historyQueries]).toEqual([3, 2_657]);
  });
});
