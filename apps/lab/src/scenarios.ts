// Concept: one experiment at a time, and always a way back. Two overlapping scenarios would make the charts
// meaningless. Anything the Lab stops, it starts again after two minutes if nobody else does.
import { setTimeout as delay } from 'node:timers/promises';
import type { ControllableService, FeatureFlags, LabRun, LabScenario, LoadResult } from '@pulse/contracts';
import { DEMO_ORGANISATIONS, demoMachines, INTERNAL_TOKEN_HEADER, SESSION_COOKIE, type Logger, type Session } from '@pulse/platform';
import type { DockerControl } from './chaos/docker.ts';
import { PROFILES, type LoadProfile } from './load/profiles.ts';
import { runLoad } from './load/runner.ts';
import { counterIncrease } from './metrics/aggregate.ts';
import type { Scraper } from './metrics/scraper.ts';

const RESTORE_AFTER_MS = 120_000;
const KEEP_RUNS = 30;
const ALL_ON = { cache: true, coalescing: true, admission: true };
const ALL_OFF = { cache: false, coalescing: false, admission: false };
const ADMISSION_ONLY = { cache: false, coalescing: false, admission: true };
const SETTLE_LIMIT_MS = 20_000;

export class LabBusyError extends Error {}

export type ScenarioOptions = {
  docker: DockerControl;
  scraper: Scraper;
  logger: Logger;
  /** Nginx, so load and probes take the same path as a browser. */
  targetUrl: string;
  simulatorUrl: string;
  internalToken: string;
};
type Outcome = { summary: string; load?: LoadResult };
type Caller = { session: Session; cookie: string };

export class ScenarioRunner {
  readonly #options: ScenarioOptions;
  readonly #stopped = new Set<ControllableService>();
  #restoreTimer: NodeJS.Timeout | undefined;
  #nextId = 1;
  runs: LabRun[] = [];
  restoreAt: number | null = null;

  constructor(options: ScenarioOptions) {
    this.#options = options;
  }

  get busy(): boolean {
    return this.runs.some((run) => run.status === 'running');
  }

  /** Starts a scenario and returns at once. The page follows its progress through `runs`. */
  start(scenario: LabScenario, protection: boolean, caller: Caller): LabRun {
    if (this.busy) throw new LabBusyError('Another scenario is still running');
    const run: LabRun = {
      id: this.#nextId++, scenario, startedAt: Date.now(), endedAt: null, status: 'running', summary: 'Running', machineId: null, load: null,
    };
    this.runs = [run, ...this.runs].slice(0, KEEP_RUNS);
    const { logger } = this.#options;
    logger.info({ scenario, protection, userId: caller.session.userId }, 'scenario started');
    this.#execute(run, protection, caller).then(
      ({ summary, load }) => Object.assign(run, { status: 'done', summary, load: load ?? null, endedAt: Date.now() }),
      (error: Error) => {
        logger.error({ scenario, err: error.message }, 'scenario failed');
        Object.assign(run, { status: 'failed', summary: error.message, endedAt: Date.now() });
      },
    );
    return run;
  }

  /** Starts everything the Lab may have stopped and returns the simulator to normal. Safe to call at any time. */
  async restore(): Promise<void> {
    clearTimeout(this.#restoreTimer);
    const { docker, scraper } = this.#options;
    for (const service of ['redis', 'worker', 'api'] as const) await docker.start(service);
    this.#stopped.clear();
    this.restoreAt = null;
    await this.#simulate({ scenario: 'reset' });
    if (!this.busy) await scraper.setFlags(ALL_ON);
  }

  async startService(service: ControllableService): Promise<void> {
    await this.#options.docker.start(service);
    this.#stopped.delete(service);
    if (this.#stopped.size === 0) {
      clearTimeout(this.#restoreTimer);
      this.restoreAt = null;
    }
  }

  async #execute(run: LabRun, protection: boolean, caller: Caller): Promise<Outcome> {
    const { organisationId } = caller.session;
    switch (run.scenario) {
      case 'stop_api_replica':
        return this.#stopReplica();
      case 'stop_redis':
        await this.#stop('redis');
        return { summary: 'Redis stopped. Events are waiting in Postgres.' };
      case 'stop_worker':
        await this.#stop('worker');
        return { summary: 'Worker stopped. Events are waiting in the Redis stream.' };
      case 'ingest_flood':
        await this.#simulate({ scenario: 'flood', multiplier: 10, seconds: 30 });
        await delay(30_000);
        return { summary: 'Sent readings at ten times the normal rate for 30 seconds.' };
      case 'dashboard_stampede':
        return this.#stampede(protection, caller);
      case 'overload': {
        const load = await this.#load(PROFILES.overload, ADMISSION_ONLY, caller);
        return { load, summary: `Refused ${load.refused.toLocaleString('en')} history requests. ${load.essential?.succeeded.toLocaleString('en')} snapshot requests succeeded, ${load.essential?.failed} did not.` };
      }
      case 'cpu_spike': {
        const machine = this.#machines(organisationId, 1)[0]!;
        run.machineId = machine.id;
        run.summary = `Holding ${machine.hostname} at 97% CPU`;
        await this.#simulate({ scenario: 'spike', machineId: machine.id, seconds: 30 });
        await delay(30_000);
        return { summary: `${machine.hostname} was at 97% CPU for 30 seconds. The alert closes after 15 seconds below 80%.` };
      }
      case 'disconnect_machines': {
        const machineIds = this.#machines(organisationId, 50).map((machine) => machine.id);
        await this.#simulate({ scenario: 'disconnect', machineIds, seconds: 35 });
        await delay(35_000);
        return { summary: '50 machines were silent for 35 seconds and are reporting again.' };
      }
      case 'duplicates_out_of_order':
        await this.#simulate({ scenario: 'duplicates', organisationId, seconds: 20 });
        await delay(20_000);
        return { summary: 'Sent every reading twice, plus late copies, for 20 seconds.' };
      case 'cross_tenant_attempt':
        return this.#crossTenant(caller);
    }
  }

  /** Stops the replica with the most browsers attached, so the reconnect is easy to see. */
  async #stopReplica(): Promise<Outcome> {
    const connections = Object.entries(this.#options.scraper.points.at(-1)?.connections ?? {}).sort((a, b) => b[1] - a[1]);
    const running = (await this.#options.docker.list()).filter((item) => item.service === 'api' && item.running);
    if (running.length < 2) throw new Error('Only one replica is running, so stopping it would stop the API');
    const target = connections.find(([name]) => running.some((item) => item.name === name))?.[0] ?? running[0]!.name;
    await this.#stop('api', target);
    return { summary: `Stopped ${target}. Its browsers moved to the other replicas.` };
  }

  async #stop(service: ControllableService, name?: string): Promise<void> {
    // Set the way back before breaking anything.
    this.#stopped.add(service);
    clearTimeout(this.#restoreTimer);
    this.restoreAt = Date.now() + RESTORE_AFTER_MS;
    this.#restoreTimer = setTimeout(() => {
      this.restore().catch((error: Error) => this.#options.logger.error({ err: error.message }, 'automatic restore failed'));
    }, RESTORE_AFTER_MS);
    await this.#options.docker.stop(service, name);
  }

  async #stampede(protection: boolean, caller: Caller): Promise<Outcome> {
    const load = await this.#load(PROFILES.stampede, protection ? ALL_ON : ALL_OFF, caller);
    return { load, summary: `Protection ${protection ? 'on' : 'off'}: ${load.succeeded.toLocaleString('en')} of ${load.requests.toLocaleString('en')} requests answered, with ${load.historyQueries.toLocaleString('en')} database ${load.historyQueries === 1 ? 'query' : 'queries'}.` };
  }

  async #load(profile: LoadProfile, flags: FeatureFlags, { cookie }: Caller): Promise<LoadResult> {
    const { scraper, targetUrl } = this.#options;
    await this.#settle();
    await scraper.setFlags(flags);
    try {
      const before = await scraper.scrape();
      const result = await runLoad(targetUrl, `${SESSION_COOKIE}=${cookie}`, profile);
      const after = await scraper.scrape();
      return { ...result, protection: flags.cache, historyQueries: counterIncrease(after, before, 'db.historyQueries') };
    } finally {
      await scraper.setFlags(ALL_ON);
    }
  }

  /** Waits for work left over from the last run, so it cannot distort the next one. */
  async #settle(): Promise<void> {
    const deadline = Date.now() + SETTLE_LIMIT_MS;
    let quiet = 0;
    while (quiet < 3 && Date.now() < deadline) {
      const { replicas } = await this.#options.scraper.scrape();
      const busy = Object.values(replicas).reduce((sum, metrics) => sum + (metrics.gauges['db.busy'] ?? 0), 0);
      quiet = busy <= 3 ? quiet + 1 : 0;
      await delay(500);
    }
  }

  #machines(organisationId: string, count: number) {
    const organisation = DEMO_ORGANISATIONS.find((item) => item.id === organisationId) ?? DEMO_ORGANISATIONS[0];
    return demoMachines(organisation)
      .map((machine) => ({ machine, order: Math.random() }))
      .sort((a, b) => a.order - b.order)
      .slice(0, count)
      .map((item) => item.machine);
  }

  /** Uses the caller's own session to try to reach the other organisation, the way an attacker would. */
  async #crossTenant({ session, cookie }: Caller): Promise<Outcome> {
    const { targetUrl } = this.#options;
    const headers = { cookie: `${SESSION_COOKIE}=${cookie}` };
    const other = DEMO_ORGANISATIONS.find((item) => item.id !== session.organisationId)!;
    const foreign = demoMachines(other)[0]!;
    const attempt = await fetch(`${targetUrl}/api/machines/${foreign.id}`, { headers, signal: AbortSignal.timeout(5_000) });
    await attempt.arrayBuffer();

    const stream = await fetch(`${targetUrl}/api/stream`, { headers, signal: AbortSignal.timeout(5_000) });
    let text = '';
    try {
      const decoder = new TextDecoder();
      for await (const chunk of stream.body!) text += decoder.decode(chunk, { stream: true });
    } catch {
      // The five-second limit ends the sample.
    }
    const tenants = [...text.matchAll(/"organisationId":"([0-9a-f-]{36})"/g)].map((match) => match[1]);
    const leaked = tenants.filter((id) => id !== session.organisationId).length;
    if (attempt.status !== 404 || leaked > 0) throw new Error(`Isolation failed: status ${attempt.status}, ${leaked} foreign events`);
    if (tenants.length === 0) throw new Error('No live events arrived, so the stream could not be checked');
    return { summary: `${foreign.hostname} at ${other.name} answered 404. ${tenants.length.toLocaleString('en')} live events checked, 0 from another organisation.` };
  }

  async #simulate(command: object): Promise<void> {
    const response = await fetch(`${this.#options.simulatorUrl}/internal/scenario`, {
      method: 'POST', headers: { [INTERNAL_TOKEN_HEADER]: this.#options.internalToken, 'content-type': 'application/json' },
      body: JSON.stringify(command), signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`The simulator answered ${response.status}`);
  }
}
