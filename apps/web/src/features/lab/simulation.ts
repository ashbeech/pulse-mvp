// Concept: an honest stand-in. The public demo must not be able to stop real services, so this plays back how the
// real Lab responds. Its shapes and load results come from one recorded local run, and the page labels all of it as simulated.
import type { ControllableService, LabContainer, LabPoint, LabRun, LabScenario, LabState, LoadResult, StartScenario } from '@pulse/contracts';
import { RequestError } from '../../api/client.ts';

const TICK_MS = 1_000;
/** Enough history for the charts to show normal running as soon as the page opens. */
const WARM_UP_MS = 90_000;
const KEEP_POINTS = 600;
const KEEP_RUNS = 30;
const RESTORE_AFTER_MS = 120_000;
/** 1,000 machines, each reporting every three seconds. */
const EVENTS_PER_SECOND = 333;
const DRAIN_PER_SECOND = 2_300;
const REPLICAS = ['api-1', 'api-2', 'api-3'];
const OTHER_CONTAINERS = ['nginx', 'postgres', 'redis', 'relay', 'simulator', 'worker'];

const LOAD_RESULTS = {
  unprotected: {
    protection: false, connections: 200, seconds: 10.2, requests: 2_457, requestsPerSecond: 241, p50: 758.3, p95: 1_055.9, p99: 1_126.9,
    succeeded: 2_457, refused: 0, failed: 0, historyQueries: 2_657, essential: null,
  },
  protected: {
    protection: true, connections: 200, seconds: 10.1, requests: 91_372, requestsPerSecond: 9_020, p50: 16.2, p95: 57.1, p99: 102.5,
    succeeded: 91_372, refused: 0, failed: 0, historyQueries: 3, essential: null,
  },
  overload: {
    protection: false, connections: 200, seconds: 15.3, requests: 37_027, requestsPerSecond: 2_422, p50: 676.4, p95: 1_138.8, p99: 1_683.5,
    succeeded: 776, refused: 36_251, failed: 0, historyQueries: 810, essential: { succeeded: 355, failed: 0, p95: 514.2 },
  },
} satisfies Record<string, LoadResult>;

type Outcome = { seconds: number; summary: string; load?: LoadResult };
/** Scenarios that finish by themselves. The other three last until the service starts again. */
const TIMED: Record<Exclude<LabScenario, 'stop_api_replica' | 'stop_redis' | 'stop_worker' | 'dashboard_stampede'>, Outcome> = {
  ingest_flood: { seconds: 30, summary: 'Readings arrived at ten times the normal rate for 30 seconds. Replicas refused the excess.' },
  overload: { seconds: 15, load: LOAD_RESULTS.overload, summary: 'Refused 36,251 history requests. 355 snapshot requests succeeded, 0 did not.' },
  cpu_spike: { seconds: 30, summary: 'One machine was at 97% CPU for 30 seconds. One alert would open after 15 seconds, then close after recovery.' },
  disconnect_machines: { seconds: 35, summary: '50 machines were silent for 35 seconds. They would turn offline after 15 seconds, then come back.' },
  duplicates_out_of_order: { seconds: 20, summary: 'Every reading arrived twice, plus late copies, for 20 seconds. The extra copies were dropped.' },
  cross_tenant_attempt: { seconds: 5, summary: 'A machine at another organisation would answer 404, and none of its live events would arrive.' },
};
const STAMPEDE: Record<'on' | 'off', Outcome> = {
  on: { seconds: 10, load: LOAD_RESULTS.protected, summary: 'Protection on: 91,372 of 91,372 requests answered, with 3 database queries.' },
  off: { seconds: 10, load: LOAD_RESULTS.unprotected, summary: 'Protection off: 2,457 of 2,457 requests answered, with 2,657 database queries.' },
};

/** Between 0 and 1, and always the same for the same second, so a chart does not change when it is drawn again. */
function noise(at: number, salt: number): number {
  const value = Math.sin((at / TICK_MS) * 12.9898 + salt * 78.233) * 43_758.5453;
  return value - Math.floor(value);
}

export class LabSimulation {
  readonly #now: () => number;
  /** The second that was simulated last. */
  #at: number;
  #points: LabPoint[] = [];
  #delay: [number, number][] = [];
  #runs: LabRun[] = [];
  #active: { run: LabRun; outcome: Outcome } | null = null;
  #nextId = 1;
  #restoreAt: number | null = null;
  /** When each stopped service stopped. */
  readonly #stopped = new Map<ControllableService, number>();
  #stoppedReplica: string | null = null;
  #connections: Record<string, number> = { 'api-1': 13, 'api-2': 14, 'api-3': 13 };
  #reconnecting = false;
  #outbox = 0;
  #streamLag = 0;

  constructor(now: () => number = Date.now) {
    this.#now = now;
    this.#at = now() - WARM_UP_MS;
  }

  /** The data delay a browser would see, in seconds. The real page measures this itself. */
  get delay(): [number, number][] {
    return this.#delay;
  }

  state(since: number): LabState {
    this.#advance();
    return {
      containers: this.#containers(),
      runs: this.#runs.map((run) => ({ ...run })),
      restoreAt: this.#restoreAt,
      points: this.#points.filter((point) => point.at > since),
    };
  }

  start({ scenario, protection = true }: StartScenario): LabRun {
    this.#advance();
    if (this.#active) throw new RequestError(409, 'conflict', 'Another scenario is still running');
    const startedAt = this.#now();
    const run: LabRun = { id: this.#nextId++, scenario, startedAt, endedAt: null, status: 'running', summary: 'Running', machineId: null, load: null };
    this.#runs = [run, ...this.#runs].slice(0, KEEP_RUNS);
    if (scenario === 'stop_api_replica' || scenario === 'stop_redis' || scenario === 'stop_worker') {
      Object.assign(run, { status: 'done', endedAt: startedAt, summary: this.#stop(scenario) });
    } else {
      this.#active = { run, outcome: scenario === 'dashboard_stampede' ? STAMPEDE[protection ? 'on' : 'off'] : TIMED[scenario] };
    }
    return { ...run };
  }

  startService(service: ControllableService): void {
    this.#advance();
    this.#startNow(service);
  }

  restore(): void {
    this.#advance();
    this.#restoreAll();
  }

  #restoreAll(): void {
    for (const service of ['redis', 'worker', 'api'] as const) this.#startNow(service);
  }

  #startNow(service: ControllableService): void {
    this.#stopped.delete(service);
    if (service === 'api' && this.#stoppedReplica) {
      // Browsers stay where they reconnected. A returning replica only gets new ones.
      this.#connections = { ...this.#connections, [this.#stoppedReplica]: 0 };
      this.#stoppedReplica = null;
    }
    if (this.#stopped.size === 0) this.#restoreAt = null;
  }

  #stop(scenario: 'stop_api_replica' | 'stop_redis' | 'stop_worker'): string {
    const now = this.#now();
    this.#restoreAt = now + RESTORE_AFTER_MS;
    if (scenario === 'stop_redis') {
      this.#stopped.set('redis', now);
      return 'Redis stopped. Events are waiting in Postgres.';
    }
    if (scenario === 'stop_worker') {
      this.#stopped.set('worker', now);
      return 'Worker stopped. Events are waiting in the Redis stream.';
    }
    if (this.#stoppedReplica) return `${this.#stoppedReplica} is already stopped.`;
    this.#stopped.set('api', now);
    const [target, moving] = Object.entries(this.#connections).sort((a, b) => b[1] - a[1])[0]!;
    const others = Object.entries(this.#connections).filter(([name]) => name !== target);
    const total = moving + others.reduce((sum, [, count]) => sum + count, 0);
    // Nginx sends each new connection to the replica with the fewest.
    this.#connections = Object.fromEntries(others.map(([name], i) => [name, Math.floor(total / others.length) + (i < total % others.length ? 1 : 0)]));
    this.#stoppedReplica = target;
    this.#reconnecting = true;
    return `Stopped ${target}. Its browsers moved to the other replicas.`;
  }

  #containers(): LabContainer[] {
    const replicas = REPLICAS.map((name) => ({ name, service: 'api', running: name !== this.#stoppedReplica }));
    const others = OTHER_CONTAINERS.map((service) => ({
      name: `${service}-1`, service, running: !(service === 'redis' || service === 'worker') || !this.#stopped.has(service),
    }));
    return [...replicas, ...others];
  }

  /** Works out every second since the last call. A browser slows timers in a hidden tab, so several may be due. */
  #advance(): void {
    const now = this.#now();
    this.#at = Math.max(this.#at, now - KEEP_POINTS * TICK_MS);
    while (this.#at + TICK_MS <= now) {
      this.#at += TICK_MS;
      if (this.#restoreAt !== null && this.#at >= this.#restoreAt) this.#restoreAll();
      if (this.#active && this.#at >= this.#active.run.startedAt + this.#active.outcome.seconds * TICK_MS) {
        const { run, outcome } = this.#active;
        Object.assign(run, { status: 'done', summary: outcome.summary, load: outcome.load ?? null, endedAt: run.startedAt + outcome.seconds * TICK_MS });
        this.#active = null;
      }
      this.#points = [...this.#points, this.#tick(this.#at)].slice(-KEEP_POINTS);
    }
  }
  /** One second of measurements. Normal running first, then what the active scenario and stopped services change. */
  #tick(at: number): LabPoint {
    const vary = (middle: number, spread: number, salt: number) => Math.round((middle + (noise(at, salt) - 0.5) * 2 * spread) * 10) / 10;
    const perReplica = (middle: number, spread: number) =>
      Object.fromEntries(Object.keys(this.#connections).map((name) => [name, Math.max(0, vary(middle, spread, REPLICAS.indexOf(name) + 20))]));
    const redisDown = this.#stopped.has('redis');
    // The simulator sends in batches, so every third second carries more.
    const ingest = (Math.floor(at / TICK_MS) % 3 === 0 ? 396 : 301) + vary(0, 4, 1);

    this.#outbox = redisDown ? this.#outbox + EVENTS_PER_SECOND : Math.max(0, this.#outbox - DRAIN_PER_SECOND);
    if (!redisDown) this.#streamLag = this.#stopped.has('worker') ? this.#streamLag + EVENTS_PER_SECOND : Math.max(0, this.#streamLag - DRAIN_PER_SECOND);

    const point: LabPoint = {
      at,
      readsPerSecond: Math.max(0, vary(2.7, 1.2, 2)), ingestPerSecond: ingest, queriesPerSecond: Math.round(ingest * 0.121),
      p50: vary(4.6, 0.8, 3), p95: vary(18, 3, 4), p99: vary(30, 6, 5), cacheHitPercent: redisDown ? 0 : vary(96, 3, 6),
      eventLoopLagMs: perReplica(2.5, 0.8), connections: { ...this.#connections },
      outboxDepth: this.#outbox, outboxOldestMs: Math.round((this.#outbox / EVENTS_PER_SECOND) * 1_000),
      // Nobody can read the length of the stream while Redis is down.
      alertsLag: redisDown ? null : this.#streamLag, fanoutLag: redisDown ? null : this.#streamLag,
      refusedIngestPerSecond: 0, refusedReadsPerSecond: 0, duplicatesPerSecond: 0, stalePerSecond: 0,
    };
    this.#delay = [...this.#delay, [at, this.#delayAt(at)] satisfies [number, number]].slice(-KEEP_POINTS);
    this.#reconnecting = false;
    return { ...point, ...this.#scenarioEffect(vary, perReplica) };
  }

  /** While Redis is down, browsers ask every five seconds. While the worker is down, nothing new reaches them. */
  #delayAt(at: number): number {
    const normal = 0.3 + noise(at, 7) * 0.2;
    const workerStopped = this.#stopped.get('worker');
    if (workerStopped !== undefined) return normal + (at - workerStopped) / 1_000;
    const redisStopped = this.#stopped.get('redis');
    if (redisStopped !== undefined) return normal + ((at - redisStopped) / 1_000) % 5;
    return this.#reconnecting ? 1.2 : normal;
  }

  #scenarioEffect(vary: (middle: number, spread: number, salt: number) => number, perReplica: (middle: number, spread: number) => Record<string, number>): Partial<LabPoint> {
    if (!this.#active) return {};
    const { run, outcome } = this.#active;
    switch (run.scenario) {
      case 'dashboard_stampede':
        return outcome.load?.protection
          ? { readsPerSecond: vary(9_000, 1_800, 8), p50: vary(5, 1, 9), p95: vary(24, 5, 10), p99: vary(55, 18, 11), cacheHitPercent: 100, eventLoopLagMs: perReplica(9, 5) }
          : { readsPerSecond: vary(250, 30, 8), queriesPerSecond: vary(310, 35, 12), p50: vary(760, 35, 9), p95: vary(1_200, 180, 10), p99: vary(1_830, 60, 11), cacheHitPercent: null };
      case 'overload':
        return {
          readsPerSecond: vary(2_420, 450, 8), refusedReadsPerSecond: vary(2_370, 400, 13), queriesPerSecond: vary(135, 25, 12),
          p50: vary(10, 0.8, 9), p95: vary(85, 18, 10), p99: vary(650, 90, 11), cacheHitPercent: null, eventLoopLagMs: perReplica(48, 28),
        };
      case 'ingest_flood':
        return { ingestPerSecond: vary(720, 400, 8), refusedIngestPerSecond: vary(2, 0.4, 13), queriesPerSecond: vary(16, 6, 12), eventLoopLagMs: perReplica(14, 11) };
      case 'duplicates_out_of_order':
        return { ingestPerSecond: vary(575, 50, 8), queriesPerSecond: vary(59, 7, 12), duplicatesPerSecond: vary(230, 45, 14), stalePerSecond: vary(215, 40, 15) };
      case 'disconnect_machines':
        // 50 of 1,000 machines are missing.
        return { ingestPerSecond: vary(316, 5, 8) };
      default:
        return {};
    }
  }
}
